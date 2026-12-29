package nextidp

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

// Response is an answer for an adapter to write: net/http's is [Response.Write], Fiber's is
// in fiberidp.
type Response struct {
	Status int
	Header http.Header
	Body   []byte
}

// Write writes the response to w.
func (r Response) Write(w http.ResponseWriter) {
	for name, values := range r.Header {
		w.Header()[name] = values
	}
	w.WriteHeader(r.Status)
	if len(r.Body) > 0 {
		_, _ = w.Write(r.Body)
	}
}

// ResourceMetadataDocument is the protected resource metadata (RFC 9728 2).
type ResourceMetadataDocument struct {
	Resource               string   `json:"resource"`
	AuthorizationServers   []string `json:"authorization_servers"`
	BearerMethodsSupported []string `json:"bearer_methods_supported"`
	ScopesSupported        []string `json:"scopes_supported,omitempty"`
	ResourceName           string   `json:"resource_name,omitempty"`
}

// ResourceMetadataURL is where the protected resource metadata is served, or "" while it's off.
func (i *Idp) ResourceMetadataURL() string { return i.metadataURL() }

func (i *Idp) metadataURL() string {
	if i.settings.metadata == nil {
		return ""
	}
	return i.settings.metadata.url
}

// ResourceMetadataDocument is this API's protected resource metadata, or an error while it's
// off.
func (i *Idp) ResourceMetadataDocument() (*ResourceMetadataDocument, error) {
	m := i.settings.metadata
	if m == nil {
		return nil, newError(CodeMisconfigured,
			"nextidp is misconfigured: ResourceMetadata (IDP_RESOURCE_METADATA) is off.")
	}
	return &ResourceMetadataDocument{
		// Exactly as the auth server lists it: clients compare it as a string.
		Resource:               i.settings.audience,
		AuthorizationServers:   []string{i.settings.issuer},
		BearerMethodsSupported: []string{"header"},
		ScopesSupported:        m.scopes,
		ResourceName:           m.name,
	}, nil
}

// ResourceMetadataResponse is the answer for a request to the protected resource metadata's
// path, and false for any other path. The path is compared as sent, percent-escapes and all. It's public and the same for everyone, so any origin
// may read it: MCP clients in a browser fetch it too.
func (i *Idp) ResourceMetadataResponse(method, path string) (Response, bool) {
	document, err := i.ResourceMetadataDocument()
	if err != nil || withoutTrailingSlashes(path) != i.settings.metadata.path {
		return Response{}, false
	}
	cors := http.Header{
		"Access-Control-Allow-Origin":  {"*"},
		"Access-Control-Allow-Methods": {"GET, HEAD, OPTIONS"},
		"Access-Control-Allow-Headers": {"*"},
	}
	switch method {
	case http.MethodOptions:
		return Response{Status: http.StatusNoContent, Header: cors}, true
	case http.MethodGet, http.MethodHead:
	default:
		return Response{Status: http.StatusMethodNotAllowed, Header: http.Header{"Allow": {"GET, HEAD, OPTIONS"}}}, true
	}
	body, _ := json.Marshal(document)
	cors.Set("Content-Type", "application/json")
	cors.Set("Cache-Control", "public, max-age=3600")
	if method == http.MethodHead {
		body = nil
	}
	return Response{Status: http.StatusOK, Header: cors, Body: body}, true
}

// ResourceMetadata serves the protected resource metadata at its path, and answers 404
// anywhere else. Mount it at /.well-known/oauth-protected-resource/ and below. It panics
// while ResourceMetadata is off: that's a mistake to find at startup.
func (i *Idp) ResourceMetadata() http.Handler {
	if _, err := i.ResourceMetadataDocument(); err != nil {
		panic(err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		response, ok := i.ResourceMetadataResponse(r.Method, r.URL.EscapedPath())
		if !ok {
			http.NotFound(w, r)
			return
		}
		response.Write(w)
	})
}

// BearerChallenge is the WWW-Authenticate challenge for a refused token (RFC 6750 3): no error
// code when there was no token at all, else invalid_token or insufficient_scope; then every
// scope the route needs, and the protected resource metadata (RFC 9728 5.1) when the API
// publishes it, which is how an MCP client finds the auth server.
func BearerChallenge(e *Error) string {
	var parts []string
	if e.Code != CodeMissingToken {
		code := "invalid_token"
		if e.Code == CodeInsufficientScope {
			code = "insufficient_scope"
		}
		parts = append(parts, "error="+quoted(code), "error_description="+quoted(e.Message))
	}
	if len(e.Scopes) > 0 {
		parts = append(parts, "scope="+quoted(strings.Join(e.Scopes, " ")))
	}
	if e.ResourceMetadata != "" {
		parts = append(parts, "resource_metadata="+quoted(e.ResourceMetadata))
	}
	if len(parts) == 0 {
		return "Bearer"
	}
	return "Bearer " + strings.Join(parts, ", ")
}

func quoted(value string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(value) + `"`
}

// TokenRefusal is the answer for a call whose token was refused, from VerifyBearer's error:
// 401 or 403 with the challenge for a token error, and 503 for a token that couldn't be
// checked, which is never a pass.
func TokenRefusal(err error) Response {
	var e *Error
	if errors.As(err, &e) && isTokenCode(e.Code) {
		status := http.StatusUnauthorized
		if e.Code == CodeInsufficientScope {
			status = http.StatusForbidden
		}
		body, _ := json.Marshal(map[string]string{"error": string(e.Code), "error_description": e.Message})
		return Response{
			Status: status,
			Header: http.Header{
				"Www-Authenticate": {BearerChallenge(e)},
				"Content-Type":     {"application/json"},
				"Cache-Control":    {"no-store"},
			},
			Body: body,
		}
	}
	body, _ := json.Marshal(map[string]string{
		"error":             "temporarily_unavailable",
		"error_description": "The token can't be checked now.",
	})
	return Response{
		Status: http.StatusServiceUnavailable,
		Header: http.Header{
			"Retry-After":   {strconv.Itoa(5)},
			"Content-Type":  {"application/json"},
			"Cache-Control": {"no-store"},
		},
		Body: body,
	}
}
