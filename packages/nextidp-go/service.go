package nextidp

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"slices"
	"strings"
	"time"
)

// A service's own access tokens (client credentials, RFC 6749 4.4), and token exchange
// (RFC 8693) for an MCP server calling another API as the person.

func (i *Idp) requireService() error {
	if i.settings.clientID == "" || i.settings.clientSecret == "" {
		return newError(CodeMisconfigured,
			"nextidp is misconfigured: ClientID (IDP_CLIENT_ID) and ClientSecret (IDP_CLIENT_SECRET) are required for service tokens: a confidential client.")
	}
	return nil
}

// scopeOf is the scopes as the token endpoint gets them, sorted, so the same set is one key.
func scopeOf(scopes []string) (string, error) {
	var list []string
	for _, scope := range scopes {
		scope = strings.TrimSpace(scope)
		if scope == "" || slices.Contains(list, scope) {
			continue
		}
		if strings.ContainsAny(scope, " \t\r\n") {
			return "", newError(CodeMisconfigured, "nextidp is misconfigured: a scope can't hold spaces.")
		}
		list = append(list, scope)
	}
	slices.Sort(list)
	return strings.Join(list, " "), nil
}

func resourceOf(resource string) (string, error) {
	if resource != "" && !isAbsoluteURI(resource) {
		return "", newError(CodeMisconfigured, "nextidp is misconfigured: a resource must be an absolute URI.")
	}
	return resource, nil
}

// ServiceToken is this service's own access token, asked for with its client credentials:
// for [Resource] (default: Resource in the Config) and with [Scopes]. Each one is kept until
// a minute before it expires, and calls at once share one request; [Fresh] asks again.
func (i *Idp) ServiceToken(ctx context.Context, opts ...TokenOption) (string, error) {
	if err := i.requireService(); err != nil {
		return "", err
	}
	o := optionsOf(opts)
	scope, err := scopeOf(o.scopes)
	if err != nil {
		return "", err
	}
	resource := o.resource
	if resource == "" {
		resource = i.settings.resource
	}
	if resource, err = resourceOf(resource); err != nil {
		return "", err
	}
	key, _ := json.Marshal([]string{resource, scope})
	return i.services.get(ctx, i.now(), string(key), o.fresh, func(ctx context.Context) (issuedToken, error) {
		form := url.Values{"grant_type": {"client_credentials"}}
		if scope != "" {
			form.Set("scope", scope)
		}
		if resource != "" {
			form.Set("resource", resource)
		}
		tokens, err := i.tokenRequest(ctx, form, CodeServiceTokenFailed)
		if err != nil {
			return issuedToken{}, err
		}
		return issued(tokens, i.now(), time.Time{}), nil
	})
}

// DropServiceToken forgets a kept service token, one an API refused before it expired, so
// the next call asks for a new one.
func (i *Idp) DropServiceToken(token string) { i.services.drop(token) }

// ExchangeToken trades the access token this API was called with (the person's) for one
// meant for [Resource], which is required, with [Scopes] (default: all the policy allows of
// the subject's). Each one is kept until a minute before it expires and never past the token
// it came from; calls at once share one request, and a refusal isn't kept.
func (i *Idp) ExchangeToken(ctx context.Context, subjectToken string, opts ...TokenOption) (string, error) {
	if err := i.requireService(); err != nil {
		return "", err
	}
	o := optionsOf(opts)
	resource, err := resourceOf(o.resource)
	if err != nil {
		return "", err
	}
	if resource == "" {
		return "", newError(CodeMisconfigured, "nextidp is misconfigured: ExchangeToken needs Resource.")
	}
	scope, err := scopeOf(o.scopes)
	if err != nil {
		return "", err
	}
	// By the token's hash: the kept map never holds the person's token itself.
	sum := sha256.Sum256([]byte(subjectToken))
	key, _ := json.Marshal([]string{base64.StdEncoding.EncodeToString(sum[:]), resource, scope})
	return i.exchanged.get(ctx, i.now(), string(key), o.fresh, func(ctx context.Context) (issuedToken, error) {
		form := url.Values{
			"grant_type":           {tokenExchangeGrant},
			"subject_token":        {subjectToken},
			"subject_token_type":   {accessTokenTypeURN},
			"requested_token_type": {accessTokenTypeURN},
			"resource":             {resource},
		}
		if scope != "" {
			form.Set("scope", scope)
		}
		tokens, err := i.tokenRequest(ctx, form, CodeTokenExchangeFailed)
		if err != nil {
			return issuedToken{}, err
		}
		return issued(tokens, i.now(), expiryOf(subjectToken)), nil
	})
}

// expiryOf is when a JWT says it expires, read without checking it (the caller checked it).
func expiryOf(token string) time.Time {
	payload, ok := decodePayload(token)
	if !ok {
		return time.Time{}
	}
	var claims struct {
		Exp any `json:"exp"`
	}
	if json.Unmarshal(payload, &claims) != nil {
		return time.Time{}
	}
	exp, _ := numericDate(claims.Exp)
	return exp
}
