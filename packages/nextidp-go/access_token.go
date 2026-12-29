package nextidp

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Checking the access tokens an API is called with (RFC 6750 bearer tokens). A JWT (one asked
// for with resource, RFC 9068) is checked against the issuer's keys; an opaque one is asked
// about at the introspection endpoint (RFC 7662).

const (
	clockSkew            = 60 * time.Second
	introspectionLife    = time.Minute
	maxIntrospectedKept  = 1000
	accessTokenType      = "at+jwt"
	accessTokenMediaType = "application/at+jwt"
)

// bearerPattern is RFC 6750 2.1's b64token after "Bearer".
var bearerPattern = regexp.MustCompile(`(?i)^Bearer +([A-Za-z0-9\-._~+/]+=*)\s*$`)

// AccessToken is an access token that checked out.
type AccessToken struct {
	// Subject is sub: the person, or for a service calling as itself, its client ID.
	Subject string
	// ClientID is the app the token was issued to.
	ClientID string
	// IsService is a service calling as itself (client credentials), not on a person's behalf.
	IsService bool
	Scopes    []string
	Audience  []string
	// ExpiresAt is zero when the token doesn't say.
	ExpiresAt time.Time
	// Claims are every claim, or every field of the introspection answer.
	Claims map[string]any
	// Raw is the token as the caller sent it: for ExchangeToken, never to pass on to another
	// API. It's left out of String, GoString and slog output.
	Raw string
}

// String leaves the token itself out.
func (t *AccessToken) String() string {
	return fmt.Sprintf("AccessToken{Subject: %q, ClientID: %q, Scopes: %q}", t.Subject, t.ClientID, t.Scopes)
}

// GoString leaves the token itself out of %#v.
func (t *AccessToken) GoString() string { return t.String() }

// LogValue leaves the token itself out of slog output.
func (t *AccessToken) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("subject", t.Subject),
		slog.String("client_id", t.ClientID),
		slog.Any("scopes", t.Scopes),
	)
}

// copy is a token a caller may change without changing the kept one.
func (t *AccessToken) copy() *AccessToken {
	out := *t
	out.Scopes = slices.Clone(t.Scopes)
	out.Audience = slices.Clone(t.Audience)
	out.Claims = cloneClaims(t.Claims)
	return &out
}

func cloneClaims(claims map[string]any) map[string]any {
	if claims == nil {
		return nil
	}
	out := make(map[string]any, len(claims))
	for name, value := range claims {
		out[name] = cloneValue(value)
	}
	return out
}

func cloneValue(value any) any {
	switch v := value.(type) {
	case map[string]any:
		return cloneClaims(v)
	case []any:
		out := make([]any, len(v))
		for n, item := range v {
			out[n] = cloneValue(item)
		}
		return out
	}
	return value
}

// HasScope reports whether the token holds scope.
func (t *AccessToken) HasScope(scope string) bool { return slices.Contains(t.Scopes, scope) }

// BearerToken is the token in an Authorization: Bearer header.
func BearerToken(authorization string) (string, bool) {
	match := bearerPattern.FindStringSubmatch(authorization)
	if match == nil {
		return "", false
	}
	return match[1], true
}

// VerifyBearer checks the token in an Authorization header. A missing one is
// [CodeMissingToken]; see [Idp.VerifyAccessToken] for the rest.
func (i *Idp) VerifyBearer(ctx context.Context, authorization string, opts ...TokenOption) (*AccessToken, error) {
	if err := i.CheckAPI(); err != nil {
		return nil, err
	}
	token, ok := BearerToken(authorization)
	if !ok {
		missing := &Error{Code: CodeMissingToken, Message: "An access token is required.", Status: 401}
		return nil, missing.refusal(optionsOf(opts).scopes, i.metadataURL())
	}
	return i.VerifyAccessToken(ctx, token, opts...)
}

// VerifyAccessToken checks an access token for this API (Audience), and that it holds every
// scope in [Scopes]. A refusal is an *Error for which [IsTokenError] is true; any other error
// means it couldn't be checked (the auth server is down), which must never let a call through.
func (i *Idp) VerifyAccessToken(ctx context.Context, token string, opts ...TokenOption) (*AccessToken, error) {
	if err := i.CheckAPI(); err != nil {
		return nil, err
	}
	required := optionsOf(opts).scopes
	checked, err := i.checkToken(ctx, token)
	if err == nil {
		err = requireScopes(checked, required)
	}
	if err != nil {
		var e *Error
		if errors.As(err, &e) && isTokenCode(e.Code) {
			return nil, e.refusal(required, i.metadataURL())
		}
		return nil, err
	}
	checked.Raw = token
	return checked, nil
}

// CheckAPI reports whether this Idp can check access tokens: it needs Audience. Adapters
// call it when they're set up, so a missing setting stops the app at startup.
func (i *Idp) CheckAPI() error {
	if i.settings.audience == "" {
		return newError(CodeMisconfigured,
			"nextidp is misconfigured: Audience (IDP_AUDIENCE) is required to check access tokens: this API's URI.")
	}
	return nil
}

func (i *Idp) checkToken(ctx context.Context, token string) (*AccessToken, error) {
	discovery, err := i.discovery(ctx)
	if err != nil {
		return nil, err
	}
	if isJWT(token) {
		return i.verifyJWT(ctx, token, discovery.JWKSURI)
	}
	return i.introspectCached(ctx, discovery, token)
}

func isJWT(token string) bool {
	_, ok := decodeHeader(token)
	return ok
}

func requireScopes(token *AccessToken, required []string) error {
	var missing []string
	for _, scope := range required {
		if !token.HasScope(scope) {
			missing = append(missing, scope)
		}
	}
	if len(missing) > 0 {
		return &Error{
			Code:    CodeInsufficientScope,
			Message: "The access token lacks: " + strings.Join(missing, " ") + ".",
			Status:  403,
			Scopes:  slices.Clone(required),
		}
	}
	return nil
}

// verifyJWT checks a JWT access token (RFC 9068): typ at+jwt, so no other kind of JWT (an ID
// token, a logout token) passes for one; a signature by one of the issuer's keys; iss; aud
// naming this API; and not expired, with 60 seconds of clock skew.
func (i *Idp) verifyJWT(ctx context.Context, token, jwksURI string) (*AccessToken, error) {
	header, _ := decodeHeader(token)
	if typ := strings.ToLower(header.Typ); typ != accessTokenType && typ != accessTokenMediaType {
		return nil, invalidToken("The token isn't a JWT access token (its typ isn't at+jwt).")
	}
	payload, _, err := i.verifySignature(ctx, token, jwksURI)
	if errors.Is(err, errKeysUnavailable) {
		return nil, newError(CodeDiscoveryFailed, "The issuer's keys couldn't be fetched.")
	}
	refused := invalidToken("The access token didn't verify: expired, for another API, or not signed by the issuer.")
	if err != nil {
		return nil, refused
	}
	var claims map[string]any
	if json.Unmarshal(payload, &claims) != nil {
		return nil, refused
	}
	now := i.now()
	exp, hasExp := numericDate(claims["exp"])
	iss, _ := claims["iss"].(string)
	switch {
	case iss != i.settings.issuer,
		!slices.Contains(audienceOf(claims["aud"]), i.settings.audience),
		!hasExp || !now.Before(exp.Add(clockSkew)):
		return nil, refused
	}
	if raw, present := claims["nbf"]; present {
		if nbf, ok := numericDate(raw); !ok || now.Add(clockSkew).Before(nbf) {
			return nil, refused
		}
	}
	return toAccessToken(claims), nil
}

func numericDate(value any) (time.Time, bool) {
	n, ok := value.(float64)
	if !ok || math.IsNaN(n) || math.IsInf(n, 0) {
		return time.Time{}, false
	}
	seconds, fraction := math.Modf(n)
	return time.Unix(int64(seconds), int64(fraction*1e9)), true
}

// audienceOf reads aud as RFC 7519 has it: a string is one audience, spaces and all.
func audienceOf(value any) []string {
	if s, ok := value.(string); ok {
		return []string{s}
	}
	return stringList(value)
}

func stringList(value any) []string {
	switch v := value.(type) {
	case string:
		return strings.Fields(v)
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	}
	return nil
}

func toAccessToken(claims map[string]any) *AccessToken {
	subject, _ := claims["sub"].(string)
	clientID, _ := claims["client_id"].(string)
	if clientID == "" {
		clientID, _ = claims["azp"].(string)
	}
	token := &AccessToken{
		Subject:   subject,
		ClientID:  clientID,
		IsService: subject != "" && subject == clientID,
		Scopes:    strings.Fields(stringOr(claims["scope"])),
		Audience:  audienceOf(claims["aud"]),
		Claims:    claims,
	}
	if _, isList := claims["scope"].([]any); isList {
		token.Scopes = stringList(claims["scope"])
	}
	if exp, ok := numericDate(claims["exp"]); ok {
		token.ExpiresAt = exp
	}
	return token
}

func stringOr(value any) string {
	s, _ := value.(string)
	return s
}

type introspectionCache struct {
	mu   sync.Mutex
	kept map[string]introspected
}

type introspected struct {
	token *AccessToken
	until time.Time
}

func (i *Idp) introspectCached(ctx context.Context, discovery *discoveryDocument, token string) (*AccessToken, error) {
	sum := sha256.Sum256([]byte(token))
	key := base64.RawStdEncoding.EncodeToString(sum[:])
	now := i.now()
	cache := &i.introspected
	cache.mu.Lock()
	if hit, ok := cache.kept[key]; ok && now.Before(hit.until) {
		cache.mu.Unlock()
		return hit.token.copy(), nil
	}
	cache.mu.Unlock()

	checked, err := i.introspect(ctx, discovery, token)
	if err != nil {
		return nil, err
	}
	until := now.Add(introspectionLife)
	if !checked.ExpiresAt.IsZero() && checked.ExpiresAt.Before(until) {
		until = checked.ExpiresAt
	}
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if cache.kept == nil {
		cache.kept = map[string]introspected{}
	}
	if len(cache.kept) >= maxIntrospectedKept {
		for old, entry := range cache.kept {
			if !now.Before(entry.until) {
				delete(cache.kept, old)
			}
		}
		for old := range cache.kept {
			if len(cache.kept) < maxIntrospectedKept {
				break
			}
			delete(cache.kept, old)
		}
	}
	cache.kept[key] = introspected{token: checked, until: until}
	return checked.copy(), nil
}

// introspect asks the auth server whether an opaque token is active, with this API's client
// credentials. The auth server answers only for tokens this client issued, or tokens for an
// API this client is linked to; to anything else it answers inactive.
func (i *Idp) introspect(ctx context.Context, discovery *discoveryDocument, token string) (*AccessToken, error) {
	if discovery.IntrospectionEndpoint == "" {
		return nil, invalidToken("The auth server has no introspection endpoint, and the token isn't a JWT.")
	}
	s := i.settings
	if s.clientID == "" || s.clientSecret == "" {
		return nil, invalidToken("An opaque access token can only be checked by introspection, which needs ClientID and ClientSecret. Ask for tokens with resource to get JWTs instead.")
	}
	form := url.Values{"token": {token}, "token_type_hint": {"access_token"}}
	header := map[string][]string{"Authorization": {basicAuth(s.clientID, s.clientSecret)}}
	got, err := i.http.postForm(ctx, discovery.IntrospectionEndpoint, form, header)
	if err != nil {
		return nil, newError(CodeDiscoveryFailed, "The introspection endpoint didn't answer.")
	}
	if !got.ok() {
		return nil, &Error{
			Code:    CodeMisconfigured,
			Message: "Introspection answered " + strconv.Itoa(got.status) + ": check ClientID and ClientSecret.",
			Status:  got.status,
		}
	}
	var claims map[string]any
	if got.json(&claims) != nil {
		return nil, invalidToken("The introspection answer isn't valid.")
	}
	active, ok := claims["active"].(bool)
	if !ok {
		return nil, invalidToken("The introspection answer isn't valid.")
	}
	if !active {
		return nil, invalidToken("The access token isn't active.")
	}
	if iss, present := claims["iss"]; present {
		if issuer, ok := iss.(string); !ok || withoutTrailingSlashes(issuer) != s.issuer {
			return nil, invalidToken("The access token is from another issuer.")
		}
	}
	checked := toAccessToken(claims)
	own := s.acceptOwnTokens && checked.ClientID == s.clientID
	if !slices.Contains(checked.Audience, s.audience) && !own {
		return nil, invalidToken("The access token is for another API.")
	}
	if !checked.ExpiresAt.IsZero() && !i.now().Before(checked.ExpiresAt) {
		return nil, invalidToken("The access token has expired.")
	}
	return checked, nil
}
