// Package management is a service's side of Next-Identity Server's management API, which is
// that server's own API, not part of OpenID Connect. It looks accounts up at once, and asks for
// a sign-out, a disable or an enable, each of which waits for an admin's approval: the answer
// is a [Request] to check back on, not something done.
//
// [Client.Organizations] is the organization API, for the client an admin chose as the
// platform: organizations, their domains, the accounts they manage (which act at once), their
// directory sync tokens and the groups their directories pushed.
//
// The service's own token (client credentials) is asked for per scope, kept, and renewed once
// if the API refuses it.
//
//	mgmt, err := management.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET
//	user, err := mgmt.FindUser(ctx, management.ByEmail("ada@example.com"))
//	req, err := mgmt.Disable(ctx, user.ID, management.Reason("Chargeback")) // pending
//	later, err := mgmt.Request(ctx, req.ID) // approved, denied, expired, failed or pending
package management

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

// The scopes the management API checks: looking accounts up, and asking for changes.
const (
	ScopeUsersRead   = "management:users.read"
	ScopeUsersManage = "management:users.manage"
)

// The organization API's scopes (ORGANIZATION_API=true on the auth server), for the platform's
// client: changing organizations and their domains, acting on their managed accounts and
// reading their directory groups, and their directory sync tokens (with SCIM=true there).
const (
	ScopeOrganizationsManage    = "organizations:manage"
	ScopeOrganizationsAccounts  = "organizations:accounts"
	ScopeOrganizationsDirectory = "organizations:directory"
)

// Path is where the API is on the auth server, after its issuer.
const Path = "/api/auth/management"

const (
	requestTimeout = 10 * time.Second
	maxAnswerBytes = 1 << 20
)

// Client calls the management API. It's safe for concurrent use.
type Client struct {
	url  string
	idp  *nextidp.Idp
	http *http.Client
	orgs *Organizations
}

// Option tunes [New].
type Option func(*settings)

type settings struct {
	url    string
	client *http.Client
}

// URL is the management API's address. Default: <issuer>/api/auth/management, where
// Next-Identity Server serves it with MANAGEMENT_API=true.
func URL(address string) Option { return func(s *settings) { s.url = address } }

// HTTPClient makes the calls to the management API. Default: the Config's HTTPClient, else one
// with a 10-second timeout.
func HTTPClient(client *http.Client) Option { return func(s *settings) { s.client = client } }

// New makes a client for a service with its own client: Issuer, ClientID and ClientSecret
// (IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET), given the API and its scopes on the auth
// server's admin screen. Server code only: it holds the client secret. It makes no request.
func New(config nextidp.Config, opts ...Option) (*Client, error) {
	if strings.TrimSpace(config.ClientID) == "" || strings.TrimSpace(config.ClientSecret) == "" {
		return nil, misconfigured("nextidp is misconfigured: ClientID (IDP_CLIENT_ID) and ClientSecret (IDP_CLIENT_SECRET) are required for the management API: a confidential client.")
	}
	idp, err := nextidp.New(config)
	if err != nil {
		return nil, err
	}
	var s settings
	for _, opt := range opts {
		if opt != nil {
			opt(&s)
		}
	}
	address := s.url
	if address == "" {
		address = strings.TrimRight(strings.TrimSpace(config.Issuer), "/") + Path
	}
	address = strings.TrimRight(address, "/")
	if !allowed(address, config.AllowHTTP) {
		return nil, misconfigured("nextidp is misconfigured: the management URL must be https, unless it's on this machine or AllowHTTP is set.")
	}
	client := s.client
	if client == nil {
		client = config.HTTPClient
	}
	if client == nil {
		client = &http.Client{Timeout: requestTimeout}
	}
	// A copy, so the caller's client is left as it was: a redirect would carry the token elsewhere.
	unredirected := *client
	unredirected.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	c := &Client{url: address, idp: idp, http: &unredirected}
	c.orgs = &Organizations{c: c}
	return c, nil
}

func allowed(address string, allowHTTP bool) bool {
	u, err := url.Parse(address)
	if err != nil || u.Host == "" || u.User != nil {
		return false
	}
	switch u.Scheme {
	case "https":
		return true
	case "http":
		if allowHTTP {
			return true
		}
		host := u.Hostname()
		if host == "localhost" || strings.HasSuffix(host, ".localhost") {
			return true
		}
		ip := net.ParseIP(host)
		return ip != nil && ip.IsLoopback()
	}
	return false
}

func misconfigured(message string) error {
	return &nextidp.Error{Code: nextidp.CodeMisconfigured, Message: message}
}

// Organizations is the organization API.
func (c *Client) Organizations() *Organizations { return c.orgs }

// Lookup finds an account: [ByEmail] or [ByID].
type Lookup struct{ name, value string }

// ByEmail finds an account by its email address.
func ByEmail(email string) Lookup { return Lookup{"email", email} }

// ByID finds an account by its id.
func ByID(id string) Lookup { return Lookup{"id", id} }

func (l Lookup) query() (string, error) {
	if l.name == "" || l.value == "" {
		return "", misconfigured("nextidp: a lookup needs ByEmail or ByID with a value.")
	}
	return url.Values{l.name: {l.value}}.Encode(), nil
}

// CallOption tunes one call. Each call says which it reads; it ignores the rest.
type CallOption func(*callOptions)

type callOptions struct {
	until         time.Time
	reason        string
	actingUser    string
	directorySync bool
	page          int
}

// Until is when a disabled account opens again by itself, within a year. Without it, the
// account stays disabled until it's enabled.
func Until(t time.Time) CallOption { return func(o *callOptions) { o.until = t } }

// Reason is why an account is disabled, for the admins who decide. The person never sees it.
func Reason(reason string) CallOption { return func(o *callOptions) { o.reason = reason } }

// ActingUser is who in the platform asked, sent as X-Acting-User and recorded beside the
// change; the auth server trusts it for nothing else. Up to 200 characters, no line breaks.
func ActingUser(user string) CallOption { return func(o *callOptions) { o.actingUser = user } }

// DirectorySync makes a setup link offer directory sync too, so the organization's admin can
// make its directory sync token on the setup page. It needs the directory scope.
func DirectorySync() CallOption { return func(o *callOptions) { o.directorySync = true } }

// Page is the page of a list to read, from 1.
func Page(page int) CallOption { return func(o *callOptions) { o.page = page } }

func optionsOf(opts []CallOption) callOptions {
	var o callOptions
	for _, opt := range opts {
		if opt != nil {
			opt(&o)
		}
	}
	return o
}

func (o callOptions) acting() (http.Header, error) {
	user := strings.TrimSpace(o.actingUser)
	if user == "" {
		return nil, nil
	}
	if len([]rune(user)) > 200 || strings.ContainsFunc(user, unicode.IsControl) {
		return nil, misconfigured("nextidp: ActingUser must be at most 200 characters, without line breaks.")
	}
	return http.Header{"X-Acting-User": {user}}, nil
}

func (o callOptions) pageQuery() string {
	if o.page == 0 {
		return ""
	}
	return "?page=" + strconv.Itoa(o.page)
}

func (o callOptions) disableBody(userID string) map[string]any {
	body := map[string]any{"userId": userID}
	if !o.until.IsZero() {
		body["until"] = iso(o.until)
	}
	if o.reason != "" {
		body["reason"] = o.reason
	}
	return body
}

func iso(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

// segment is an id as one path segment. "." and ".." would move the call to another path, so
// they're refused, as is an empty id.
func segment(id string) (string, error) {
	if id == "" || id == "." || id == ".." {
		return "", misconfigured(`nextidp: an id must not be empty, "." or "..".`)
	}
	return url.PathEscape(id), nil
}

type answer struct {
	status int
	body   []byte
}

func (a answer) ok() bool { return a.status >= 200 && a.status < 300 }

// call sends a request with the service's token for scopes; a refused token is renewed once.
func (c *Client) call(ctx context.Context, scopes []string, method, path string, body any, header http.Header) (answer, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return answer{}, misconfigured("nextidp: the call's body couldn't be written.")
		}
	}
	token, err := c.idp.ServiceToken(ctx, nextidp.Scopes(scopes...), nextidp.Resource(c.url))
	if err != nil {
		return answer{}, err
	}
	got, err := c.send(ctx, method, path, payload, header, token)
	if err != nil || got.status != http.StatusUnauthorized {
		return got, err
	}
	c.idp.DropServiceToken(token)
	if token, err = c.idp.ServiceToken(ctx, nextidp.Scopes(scopes...), nextidp.Resource(c.url), nextidp.Fresh()); err != nil {
		return answer{}, err
	}
	return c.send(ctx, method, path, payload, header, token)
}

func (c *Client) send(ctx context.Context, method, path string, payload []byte, header http.Header, token string) (answer, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	var reader io.Reader
	if payload != nil {
		reader = bytes.NewReader(payload)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.url+path, reader)
	if err != nil {
		return answer{}, unavailable()
	}
	for name, values := range header {
		request.Header[name] = values
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Accept", "application/json")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	// The client's own error can carry the URL and the request with its token, so none is kept.
	response, err := c.http.Do(request)
	if err != nil {
		return answer{}, unavailable()
	}
	defer response.Body.Close()
	var buffer bytes.Buffer
	if _, err := io.Copy(&buffer, io.LimitReader(response.Body, maxAnswerBytes+1)); err != nil || buffer.Len() > maxAnswerBytes {
		return answer{}, unavailable()
	}
	return answer{status: response.StatusCode, body: buffer.Bytes()}, nil
}

// decode reads an answer the API accepted into v.
func decode(a answer, v any) error {
	if err := json.Unmarshal(a.body, v); err != nil {
		return &Error{Code: CodeUnavailable, Status: a.status, Message: "The management API's answer couldn't be read."}
	}
	return nil
}

func (c *Client) get(ctx context.Context, scope, path string, v any) (bool, error) {
	got, err := c.call(ctx, []string{scope}, http.MethodGet, path, nil, nil)
	if err != nil {
		return false, err
	}
	if got.status == http.StatusNotFound {
		return false, nil
	}
	if !got.ok() {
		return false, refusalOf(got)
	}
	return true, decode(got, v)
}

func (c *Client) post(ctx context.Context, scopes []string, path string, body any, header http.Header, v any) error {
	got, err := c.call(ctx, scopes, http.MethodPost, path, body, header)
	if err != nil {
		return err
	}
	if !got.ok() {
		return refusalOf(got)
	}
	return decode(got, v)
}

// FindUser is an account by email or id, at once; nil when there's none. Needs
// [ScopeUsersRead].
func (c *Client) FindUser(ctx context.Context, by Lookup) (*User, error) {
	query, err := by.query()
	if err != nil {
		return nil, err
	}
	var data struct {
		User User `json:"user"`
	}
	found, err := c.get(ctx, ScopeUsersRead, "/users?"+query, &data)
	if err != nil || !found {
		return nil, err
	}
	return &data.User, nil
}

func (c *Client) ask(ctx context.Context, path string, body map[string]any) (*Request, error) {
	var data struct {
		Request Request `json:"request"`
	}
	if err := c.post(ctx, []string{ScopeUsersManage}, path, body, nil, &data); err != nil {
		return nil, err
	}
	return &data.Request, nil
}

// SignOut asks for the account to be signed out everywhere. It waits for an admin: not done
// yet. Needs [ScopeUsersManage].
func (c *Client) SignOut(ctx context.Context, userID string) (*Request, error) {
	return c.ask(ctx, "/users/sign-out", map[string]any{"userId": userID})
}

// Disable asks for the account to be disabled, [Until] a date or until enabled, with a
// [Reason] for the admins. It waits for an admin. Needs [ScopeUsersManage].
func (c *Client) Disable(ctx context.Context, userID string, opts ...CallOption) (*Request, error) {
	return c.ask(ctx, "/users/disable", optionsOf(opts).disableBody(userID))
}

// Enable asks for a disabled account to be enabled. It waits for an admin. It's refused for an
// account an admin disabled on the admin pages ([RefusalDisabledByAdmin]), and for one that
// isn't disabled ([RefusalNotDisabled]). Needs [ScopeUsersManage].
func (c *Client) Enable(ctx context.Context, userID string) (*Request, error) {
	return c.ask(ctx, "/users/enable", map[string]any{"userId": userID})
}

// Request is one of this service's requests as it stands now; nil when there's none.
func (c *Client) Request(ctx context.Context, id string) (*Request, error) {
	at, err := segment(id)
	if err != nil {
		return nil, err
	}
	var data struct {
		Request Request `json:"request"`
	}
	found, err := c.get(ctx, ScopeUsersManage, "/requests/"+at, &data)
	if err != nil || !found {
		return nil, err
	}
	return &data.Request, nil
}

// RequestFilter narrows [Client.Requests]; its zero value lists them all.
type RequestFilter struct {
	// Status is one of the Request statuses, like [RequestApproved].
	Status string
	// UserID keeps only requests about this account.
	UserID string
	// Since keeps only requests decided or expired since then: what changed since the last
	// check.
	Since time.Time
	// Page is from 1; 50 requests a page.
	Page int
}

// Requests are this service's requests, newest first, 50 a page.
func (c *Client) Requests(ctx context.Context, filter RequestFilter) (*RequestPage, error) {
	query := url.Values{}
	if filter.Status != "" {
		query.Set("status", filter.Status)
	}
	if filter.UserID != "" {
		query.Set("userId", filter.UserID)
	}
	if !filter.Since.IsZero() {
		query.Set("since", iso(filter.Since))
	}
	if filter.Page != 0 {
		query.Set("page", strconv.Itoa(filter.Page))
	}
	path := "/requests"
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	got, err := c.call(ctx, []string{ScopeUsersManage}, http.MethodGet, path, nil, nil)
	if err != nil {
		return nil, err
	}
	if !got.ok() {
		return nil, refusalOf(got)
	}
	var page RequestPage
	return &page, decode(got, &page)
}

// IsRefusal reports whether err is the API refusing with this code, like
// [RefusalDisabledByAdmin].
func IsRefusal(err error, refusal string) bool {
	var e *Error
	return errors.As(err, &e) && e.Code == CodeRefused && e.Refusal == refusal
}
