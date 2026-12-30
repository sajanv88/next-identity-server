package nextidp

import (
	"errors"
	"slices"
)

// ErrorCode says what went wrong, as a fixed word an app can switch on.
type ErrorCode string

const (
	// CodeMisconfigured means a setting is missing or wrong; the message names every one.
	CodeMisconfigured ErrorCode = "misconfigured"
	// CodeDiscoveryFailed means the auth server's discovery document or keys couldn't be
	// fetched, so nothing could be checked.
	CodeDiscoveryFailed ErrorCode = "discovery_failed"
	// CodeMissingToken means an API was called without an access token (401).
	CodeMissingToken ErrorCode = "missing_token"
	// CodeInvalidToken means the access token is expired, revoked, for another API, or not
	// valid at all (401).
	CodeInvalidToken ErrorCode = "invalid_token"
	// CodeInsufficientScope means the access token is valid but lacks a scope (403).
	CodeInsufficientScope ErrorCode = "insufficient_scope"
	// CodeServiceTokenFailed means the token endpoint refused this service's client
	// credentials, or didn't answer.
	CodeServiceTokenFailed ErrorCode = "service_token_failed"
	// CodeTokenExchangeFailed means the token endpoint refused a token exchange (RFC 8693),
	// or didn't answer.
	CodeTokenExchangeFailed ErrorCode = "token_exchange_failed"
	// CodeTokenFailed means the token endpoint refused a sign-in's code, or didn't answer.
	CodeTokenFailed ErrorCode = "token_failed"
	// CodeInvalidIDToken means an ID token didn't verify, or none came back.
	CodeInvalidIDToken ErrorCode = "invalid_id_token"
	// CodeRefreshFailed means a session couldn't be refreshed.
	CodeRefreshFailed ErrorCode = "refresh_failed"
	// CodeUserinfoFailed means the userinfo endpoint refused or didn't answer.
	CodeUserinfoFailed ErrorCode = "userinfo_failed"
	// CodePushedAuthorizationFailed means a sign-in's parameters couldn't be pushed (RFC 9126).
	CodePushedAuthorizationFailed ErrorCode = "pushed_authorization_failed"
	// CodeRevocationFailed means a sign-out's refresh token couldn't be revoked; the session
	// ended in the app all the same.
	CodeRevocationFailed ErrorCode = "revocation_failed"
	// CodeSessionStoreFailed means the session store didn't answer or refused; Unwrap gives
	// what it returned.
	CodeSessionStoreFailed ErrorCode = "session_store_failed"
	// CodeInvalidLogoutToken means a back-channel logout didn't carry a valid logout token.
	CodeInvalidLogoutToken ErrorCode = "invalid_logout_token"
	// CodeInvalidWebhook means a webhook wasn't a Security Event Token for this service (400);
	// WebhookError is RFC 8935's code for it.
	CodeInvalidWebhook ErrorCode = "invalid_webhook"
)

// SignInError is the word a failed sign-in lands on ErrorPath with, as ?error=<word>.
type SignInError string

const (
	// SignInAccessDenied: the person said no at the auth server.
	SignInAccessDenied SignInError = "access_denied"
	// SignInExpired: the sign-in took too long, or its cookie is gone (another browser, or
	// the back button after it finished).
	SignInExpired SignInError = "expired"
	// SignInStateMismatch: the answer doesn't belong to this browser's sign-in.
	SignInStateMismatch SignInError = "state_mismatch"
	// SignInTokenFailed: the code couldn't be redeemed.
	SignInTokenFailed SignInError = "token_failed"
	// SignInInvalidIDToken: the ID token didn't verify.
	SignInInvalidIDToken SignInError = "invalid_id_token"
	// SignInRefreshFailed: the session couldn't be refreshed.
	SignInRefreshFailed SignInError = "refresh_failed"
)

// IsSignInError reports whether value is one of the words a failed sign-in lands with, so an
// error page shows only those, never what a link made up.
func IsSignInError(value string) bool {
	switch SignInError(value) {
	case SignInAccessDenied, SignInExpired, SignInStateMismatch, SignInTokenFailed,
		SignInInvalidIDToken, SignInRefreshFailed:
		return true
	}
	return false
}

// Error is every error nextidp returns. Its message never holds a token, a secret or a
// claim. Use [errors.As] to read it.
type Error struct {
	Code    ErrorCode
	Message string
	// Status is the HTTP status the auth server answered with, when there was one; for a
	// token error, the status to answer the caller with (401 or 403).
	Status int
	// Scopes are, for a token error, the scopes the route needs, for the challenge.
	Scopes []string
	// ResourceMetadata is, for a token error, this API's protected resource metadata URL
	// (RFC 9728), named in the challenge so an MCP client can find the auth server.
	ResourceMetadata string
	// WebhookError is, for a refused webhook, RFC 8935's error code, answered as err.
	WebhookError WebhookError

	cause error
}

func (e *Error) Error() string { return "nextidp: " + string(e.Code) + ": " + e.Message }

// Unwrap is the session store's own error, for CodeSessionStoreFailed; nil otherwise.
func (e *Error) Unwrap() error { return e.cause }

// IsTokenError reports whether err refuses a caller's token: missing, invalid or lacking a
// scope. Any other error means the token couldn't be checked, which is never a pass.
func IsTokenError(err error) bool {
	var e *Error
	return errors.As(err, &e) && isTokenCode(e.Code)
}

func isTokenCode(code ErrorCode) bool {
	return code == CodeMissingToken || code == CodeInvalidToken || code == CodeInsufficientScope
}

func newError(code ErrorCode, message string) *Error {
	return &Error{Code: code, Message: message}
}

func invalidToken(message string) *Error {
	return &Error{Code: CodeInvalidToken, Message: message, Status: 401}
}

// refusal is the token error with the route's scopes and the metadata URL, for the challenge.
func (e *Error) refusal(scopes []string, metadata string) *Error {
	out := *e
	if len(scopes) > 0 {
		out.Scopes = slices.Clone(scopes)
	}
	out.ResourceMetadata = metadata
	return &out
}
