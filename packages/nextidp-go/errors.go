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
)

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
}

func (e *Error) Error() string { return "nextidp: " + string(e.Code) + ": " + e.Message }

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
