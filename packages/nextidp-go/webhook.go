package nextidp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Receiving Next-Identity Server's webhooks: each is a Security Event Token (RFC 8417) pushed
// as RFC 8935 says, signed with the issuer's keys and addressed to this service's client ID.

const (
	// SecurityEventContentType is the content type a webhook is posted with (RFC 8935).
	SecurityEventContentType = "application/secevent+jwt"
	// DefaultWebhookMaxAge is how old a webhook's token may be: each retry is signed again.
	DefaultWebhookMaxAge = 5 * time.Minute
	// MaxWebhookBytes is the largest webhook body read.
	MaxWebhookBytes = 64 << 10

	webhookClockSkew = 60 * time.Second
)

// WebhookError is RFC 8935 2.3's error code a refused webhook is answered with, as err.
type WebhookError string

const (
	// WebhookInvalidRequest: not a Security Event Token for this service (content type, typ,
	// a claim, or no event).
	WebhookInvalidRequest WebhookError = "invalid_request"
	// WebhookInvalidKey: no key of the issuer's matches it. The server sends it again later.
	WebhookInvalidKey WebhookError = "invalid_key"
	// WebhookInvalidIssuer: it's from another issuer.
	WebhookInvalidIssuer WebhookError = "invalid_issuer"
	// WebhookInvalidAudience: it's addressed to another service.
	WebhookInvalidAudience WebhookError = "invalid_audience"
	// WebhookAuthenticationFailed: its signature doesn't check out, or it isn't signed.
	WebhookAuthenticationFailed WebhookError = "authentication_failed"
)

// WebhookEvent is a webhook that checked out: one event from Next-Identity Server.
type WebhookEvent struct {
	// Type is its name, such as user.created or verification; the URI for an unknown one.
	Type string
	// URI is the event's URI in the token, as Shared Signals names it where it has one.
	URI string
	// Payload is what happened: ids and fixed words, and the person's email and name when
	// the webhook asked.
	Payload map[string]any
	// JTI is the event's id, the same on every retry: keep it a day to drop a repeat.
	JTI string
	// Txn is the server's id for what caused it, when it gave one.
	Txn string
	// IssuedAt is when it was signed.
	IssuedAt time.Time
	// Claims are every claim of the token.
	Claims map[string]any
}

// WebhookOption changes how a webhook is checked.
type WebhookOption func(*webhookOptions)

type webhookOptions struct{ maxAge time.Duration }

// WebhookMaxAge is how old a webhook's token may be (DefaultWebhookMaxAge).
func WebhookMaxAge(d time.Duration) WebhookOption {
	return func(o *webhookOptions) { o.maxAge = d }
}

// WebhookHandler handles a webhook that checked out. Returning nil answers 202; an error
// answers 500, and the server sends it again.
type WebhookHandler func(ctx context.Context, event *WebhookEvent) error

var securityEventTypes = []string{"secevent+jwt", "application/secevent+jwt"}

const (
	risc = "https://schemas.openid.net/secevent/risc/event-type"
	caep = "https://schemas.openid.net/secevent/caep/event-type"
)

var standardEvents = map[string]string{
	risc + "/account-disabled":  "user.disabled",
	risc + "/account-enabled":   "user.enabled",
	risc + "/account-purged":    "user.deleted",
	caep + "/session-revoked":   "user.signed_out_everywhere",
	caep + "/credential-change": "user.credential_changed",
	"https://schemas.openid.net/secevent/ssf/event-type/verification": "verification",
}

func refusedWebhook(code WebhookError, message string) *Error {
	return &Error{Code: CodeInvalidWebhook, Message: message, Status: http.StatusBadRequest, WebhookError: code}
}

// CheckWebhooks reports whether this Idp can receive webhooks: it needs ClientID, which they're
// addressed to. Webhook calls it.
func (i *Idp) CheckWebhooks() error {
	if i.settings.clientID == "" {
		return newError(CodeMisconfigured, "nextidp is misconfigured: ClientID (IDP_CLIENT_ID) is required for webhooks: they're addressed to it.")
	}
	return nil
}

// VerifyWebhook checks a webhook's content type and body: a Security Event Token signed by one
// of the issuer's keys, typ secevent+jwt, iss the issuer, aud this service's ClientID, a jti,
// iat within WebhookMaxAge and not ahead, and an event. A refusal is an *Error with
// CodeInvalidWebhook and RFC 8935's WebhookError; CodeDiscoveryFailed means the issuer's keys
// couldn't be fetched. [WebhookRefusal] is the answer for either. Duplicates aren't dropped.
func (i *Idp) VerifyWebhook(ctx context.Context, contentType string, body []byte, opts ...WebhookOption) (*WebhookEvent, error) {
	if err := i.CheckWebhooks(); err != nil {
		return nil, err
	}
	options := webhookOptions{maxAge: DefaultWebhookMaxAge}
	for _, opt := range opts {
		opt(&options)
	}
	if media, _, err := mime.ParseMediaType(contentType); err != nil || media != SecurityEventContentType {
		return nil, refusedWebhook(WebhookInvalidRequest, "The content type isn't "+SecurityEventContentType+".")
	}
	if len(body) > MaxWebhookBytes {
		return nil, refusedWebhook(WebhookInvalidRequest, "The body is too large.")
	}
	if !utf8.Valid(body) {
		return nil, refusedWebhook(WebhookInvalidRequest, "The body isn't a JWT.")
	}
	discovery, err := i.discovery(ctx)
	if err != nil {
		return nil, err
	}
	return i.verifySecurityEvent(ctx, strings.TrimSpace(string(body)), discovery.JWKSURI, options.maxAge)
}

func (i *Idp) verifySecurityEvent(ctx context.Context, token, jwksURI string, maxAge time.Duration) (*WebhookEvent, error) {
	payload, header, err := i.verifySignature(ctx, token, jwksURI)
	switch {
	case errors.Is(err, errKeysUnavailable):
		return nil, newError(CodeDiscoveryFailed, "The issuer's keys couldn't be fetched.")
	case errors.Is(err, errNotJWS):
		return nil, refusedWebhook(WebhookInvalidRequest, "The body isn't a JWT.")
	case errors.Is(err, errNoMatchingKey):
		return nil, refusedWebhook(WebhookInvalidKey, "No key of the issuer's matches the token's.")
	case err != nil:
		return nil, refusedWebhook(WebhookAuthenticationFailed, "Its signature doesn't check out.")
	}
	var claims map[string]any
	if json.Unmarshal(payload, &claims) != nil {
		return nil, refusedWebhook(WebhookInvalidRequest, "Its claims aren't JSON.")
	}
	if iss, _ := claims["iss"].(string); iss != i.settings.issuer {
		return nil, refusedWebhook(WebhookInvalidIssuer, "It's from another issuer.")
	}
	if !slices.Contains(audienceOf(claims["aud"]), i.settings.clientID) {
		return nil, refusedWebhook(WebhookInvalidAudience, "It's addressed to another service.")
	}
	if !slices.Contains(securityEventTypes, strings.ToLower(header.Typ)) {
		return nil, refusedWebhook(WebhookInvalidRequest, "It isn't a Security Event Token (its typ isn't secevent+jwt).")
	}
	jti, _ := claims["jti"].(string)
	if jti == "" {
		return nil, refusedWebhook(WebhookInvalidRequest, "It has no jti.")
	}
	issuedAt, ok := numericDate(claims["iat"])
	if !ok {
		return nil, refusedWebhook(WebhookInvalidRequest, "It has no iat.")
	}
	now := i.now()
	if issuedAt.After(now.Add(webhookClockSkew)) {
		return nil, refusedWebhook(WebhookInvalidRequest, "It was signed in the future.")
	}
	if now.Sub(issuedAt) > maxAge+webhookClockSkew {
		return nil, refusedWebhook(WebhookInvalidRequest, "It was signed too long ago.")
	}
	uri, event, ok := firstEvent(payload)
	if !ok {
		return nil, refusedWebhook(WebhookInvalidRequest, "It carries no event.")
	}
	txn, _ := claims["txn"].(string)
	return &WebhookEvent{
		Type:     eventType(uri, i.settings.issuer),
		URI:      uri,
		Payload:  event,
		JTI:      jti,
		Txn:      txn,
		IssuedAt: issuedAt,
		Claims:   claims,
	}, nil
}

// firstEvent is the first member of events, in the token's own order, when it's an object.
func firstEvent(payload []byte) (string, map[string]any, bool) {
	var wrapper struct {
		Events json.RawMessage `json:"events"`
	}
	if json.Unmarshal(payload, &wrapper) != nil || len(wrapper.Events) == 0 {
		return "", nil, false
	}
	decoder := json.NewDecoder(bytes.NewReader(wrapper.Events))
	if open, err := decoder.Token(); err != nil || open != json.Delim('{') {
		return "", nil, false
	}
	key, err := decoder.Token()
	uri, isKey := key.(string)
	if err != nil || !isKey {
		return "", nil, false
	}
	var event map[string]any
	if decoder.Decode(&event) != nil || event == nil {
		return "", nil, false
	}
	return uri, event, true
}

func eventType(uri, issuer string) string {
	if name, ok := standardEvents[uri]; ok {
		return name
	}
	if own := issuer + "/events/"; strings.HasPrefix(uri, own) {
		return uri[len(own):]
	}
	return uri
}

// WebhookRefusal is the answer to a webhook that wasn't taken: RFC 8935's 400 with err for a
// refusal, which the server doesn't send again (but for invalid_key); 503 when the issuer's
// keys couldn't be fetched, and 500 for anything else, which it does.
func WebhookRefusal(err error) Response {
	var e *Error
	if errors.As(err, &e) && e.Code == CodeInvalidWebhook && e.WebhookError != "" {
		body, _ := json.Marshal(map[string]string{"err": string(e.WebhookError), "description": e.Message})
		return Response{
			Status: http.StatusBadRequest,
			Header: http.Header{"Content-Type": {"application/json"}, "Cache-Control": {"no-store"}},
			Body:   body,
		}
	}
	status := http.StatusInternalServerError
	if errors.As(err, &e) && e.Code == CodeDiscoveryFailed {
		status = http.StatusServiceUnavailable
	}
	return Response{Status: status, Header: http.Header{"Cache-Control": {"no-store"}}}
}

// ReceiveWebhook is what a webhook route does, for the adapters: check it, hand it to handler,
// and answer 202, RFC 8935's 400, 503 without keys, or 500 when handler fails.
func (i *Idp) ReceiveWebhook(ctx context.Context, method, contentType string, body []byte, handler WebhookHandler, opts ...WebhookOption) Response {
	if method != http.MethodPost {
		return Response{Status: http.StatusMethodNotAllowed, Header: http.Header{"Allow": {http.MethodPost}}}
	}
	event, err := i.VerifyWebhook(ctx, contentType, body, opts...)
	if err != nil {
		var e *Error
		if errors.As(err, &e) && e.Code != CodeInvalidWebhook {
			i.logger.Error("nextidp: a webhook couldn't be checked", "code", string(e.Code))
		}
		return WebhookRefusal(err)
	}
	if err := handler(ctx, event); err != nil {
		return Response{Status: http.StatusInternalServerError, Header: http.Header{"Cache-Control": {"no-store"}}}
	}
	return Response{Status: http.StatusAccepted, Header: http.Header{"Cache-Control": {"no-store"}}}
}

// Webhook is an http.Handler for a webhook route (net/http's ServeMux, chi's Post): each is
// checked and handed to handler, and answered as [Idp.ReceiveWebhook] says. The body is read
// no further than MaxWebhookBytes. It panics without ClientID: that's a mistake to find at
// startup.
func (i *Idp) Webhook(handler WebhookHandler, opts ...WebhookOption) http.Handler {
	if err := i.CheckWebhooks(); err != nil {
		panic(err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, MaxWebhookBytes+1))
		if err != nil {
			WebhookRefusal(refusedWebhook(WebhookInvalidRequest, "The body couldn't be read.")).Write(w)
			return
		}
		i.ReceiveWebhook(r.Context(), r.Method, r.Header.Get("Content-Type"), body, handler, opts...).Write(w)
	})
}
