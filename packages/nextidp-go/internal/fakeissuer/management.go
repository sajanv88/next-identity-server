package fakeissuer

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
)

// ManagementPath is where the fake management API is, as on Next-Identity Server.
const ManagementPath = "/api/auth/management"

// Ids the fake management API answers with.
const (
	ManagedUserID  = "6f1c1a1e-2b3c-4d5e-8f90-123456789abc"
	OrganizationID = "0b6d7e3a-1c2d-4e5f-9a8b-7c6d5e4f3a2b"
	GroupID        = "3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a99"
)

// ManagementCall is one request the fake management API got.
type ManagementCall struct {
	Method string
	// Path is after ManagementPath, without the query.
	Path string
	// Escaped is the whole path as sent.
	Escaped string
	Query   url.Values
	// Body is the JSON body, nil for none.
	Body       map[string]any
	Token      string
	ActingUser []string
}

// Management is the management API, a port of the npm package's management test's fake.
type Management struct {
	issuer *Issuer

	mu      sync.Mutex
	calls   []ManagementCall
	answers map[string][]answer
	refused map[string]bool
	// RefuseEveryToken answers 401 invalid_token whatever the token.
	RefuseEveryToken bool
	// Hangup drops every connection without an answer.
	Hangup bool
}

type answer struct {
	status int
	body   any
}

// Answer makes the next call to path (after ManagementPath, without the query) answer this,
// before its usual answer.
func (m *Management) Answer(path string, status int, body any) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.answers[path] = append(m.answers[path], answer{status, body})
}

// Refuse answers 401 invalid_token to this token from now on.
func (m *Management) Refuse(token string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.refused[token] = true
}

// Calls are the calls so far, in order.
func (m *Management) Calls() []ManagementCall {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]ManagementCall(nil), m.calls...)
}

// SCIMURL is the SCIM base URL the fake answers with.
func (m *Management) SCIMURL() string { return m.issuer.URL + "/api/auth/scim/v2" }

// Pending is a request as the API answers one, with id.
func Pending(id string) map[string]any {
	return map[string]any{
		"id": id, "action": "user.disable", "userId": ManagedUserID, "status": "pending",
		"until": nil, "note": nil, "problem": nil,
		"createdAt": "2026-12-04T12:00:00.000Z", "expiresAt": "2026-12-11T12:00:00.000Z", "decidedAt": nil,
	}
}

// Acme is the organization the fake answers with.
func Acme() map[string]any {
	return map[string]any{
		"id": OrganizationID, "name": "Acme",
		"domains": []any{map[string]any{
			"domain": "acme.example", "verified": false,
			"record": map[string]any{"name": "_next-identity.acme.example", "value": "next-identity-domain=abc"},
		}},
		"requireSso": false, "requireTwoFactor": false, "createdAt": "2026-12-19T12:00:00.000Z",
	}
}

// Engineering is the directory group the fake answers with.
func Engineering() map[string]any {
	return map[string]any{
		"id": GroupID, "name": "Engineering", "externalId": "ext-engineering", "members": 3,
		"createdAt": "2026-12-24T10:00:00.000Z", "updatedAt": "2026-12-24T10:00:00.000Z",
	}
}

func (m *Management) serve(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	hangup, refuseAll := m.Hangup, m.RefuseEveryToken
	m.mu.Unlock()
	if hangup {
		panic(http.ErrAbortHandler)
	}
	path := strings.TrimPrefix(r.URL.Path, ManagementPath)
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	call := ManagementCall{Method: r.Method, Path: path, Escaped: r.URL.EscapedPath(), Query: r.URL.Query(), Token: token, ActingUser: r.Header.Values("X-Acting-User")}
	if raw, _ := io.ReadAll(r.Body); len(raw) > 0 {
		_ = json.Unmarshal(raw, &call.Body)
	}
	m.mu.Lock()
	m.calls = append(m.calls, call)
	refused := refuseAll || m.refused[token]
	var queued *answer
	if list := m.answers[path]; len(list) > 0 {
		queued, m.answers[path] = &list[0], list[1:]
	}
	m.mu.Unlock()
	switch {
	case refused:
		write(w, http.StatusUnauthorized, map[string]any{"error": "invalid_token"})
	case queued != nil:
		write(w, queued.status, queued.body)
	default:
		status, body := m.usual(path, r.URL.Query())
		write(w, status, body)
	}
}

func (m *Management) usual(path string, query url.Values) (int, any) {
	account := map[string]any{"id": ManagedUserID, "email": "ada@acme.example", "status": "active"}
	org := "/organizations/" + OrganizationID
	switch {
	case path == "/users":
		return http.StatusOK, map[string]any{"user": map[string]any{"id": ManagedUserID, "email": query.Get("email"), "status": "active"}}
	case strings.HasPrefix(path, "/users/"):
		return http.StatusAccepted, map[string]any{"request": Pending("req-1")}
	case strings.HasPrefix(path, "/requests/"):
		return http.StatusOK, map[string]any{"request": Pending(strings.TrimPrefix(path, "/requests/"))}
	case path == "/requests":
		return http.StatusOK, map[string]any{"requests": []any{Pending("req-1")}, "page": 1, "pageCount": 1, "total": 1}
	case path == "/organizations":
		return http.StatusCreated, map[string]any{"organization": Acme()}
	case path == org, strings.HasSuffix(path, "/rename"), strings.HasSuffix(path, "/domains"):
		return http.StatusOK, map[string]any{"organization": Acme()}
	case strings.HasSuffix(path, "/verify-domains"):
		return http.StatusOK, map[string]any{"organization": Acme(), "missing": []any{}}
	case strings.HasSuffix(path, "/settings"):
		settled := Acme()
		settled["requireSso"], settled["requireTwoFactor"] = true, true
		return http.StatusOK, map[string]any{"organization": settled}
	case strings.HasSuffix(path, "/delete"):
		return http.StatusOK, map[string]any{"deleted": true}
	case strings.HasSuffix(path, "/setup-link/end"):
		return http.StatusOK, map[string]any{"ended": 2}
	case strings.HasSuffix(path, "/setup-link"):
		return http.StatusCreated, map[string]any{"url": m.issuer.URL + "/setup?token=nsl_x", "expiresAt": "2026-12-21T10:00:00.000Z"}
	case strings.HasSuffix(path, "/accounts"):
		return http.StatusOK, map[string]any{"accounts": []any{account}, "page": 1, "pageCount": 1, "total": 1}
	case strings.HasSuffix(path, "/accounts/lookup"):
		return http.StatusOK, map[string]any{"account": account}
	case strings.HasSuffix(path, "/groups") && strings.Contains(path, "/accounts/"):
		return http.StatusOK, map[string]any{"groups": []any{Engineering()}}
	case strings.Contains(path, "/accounts/"):
		return http.StatusOK, map[string]any{"account": account}
	case strings.HasSuffix(path, "/scim/token/revoke"):
		return http.StatusOK, map[string]any{"revoked": true}
	case strings.HasSuffix(path, "/scim/token"):
		return http.StatusCreated, map[string]any{"url": m.SCIMURL(), "token": "scim_x", "expiresAt": "2027-12-26T10:00:00.000Z"}
	case strings.HasSuffix(path, "/scim"):
		return http.StatusOK, map[string]any{"url": m.SCIMURL(), "token": nil}
	case strings.HasSuffix(path, "/members"):
		return http.StatusOK, map[string]any{"group": Engineering(), "accounts": []any{account}, "page": 1, "pageCount": 1, "total": 1}
	case strings.HasSuffix(path, "/groups"):
		return http.StatusOK, map[string]any{"groups": []any{Engineering()}, "page": 1, "pageCount": 1, "total": 1}
	}
	return http.StatusNotFound, map[string]any{"error": "not_found"}
}
