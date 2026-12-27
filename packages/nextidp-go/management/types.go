package management

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/url"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

// The codes of an [Error].
const (
	// CodeRefused means the management API answered with a refusal; Refusal says which.
	CodeRefused nextidp.ErrorCode = "management_refused"
	// CodeUnavailable means the management API didn't answer, or its answer couldn't be read.
	CodeUnavailable nextidp.ErrorCode = "management_unavailable"
)

// What the management API refuses with, in [Error.Refusal]. The server may send others.
const (
	// RefusalInvalidToken: the token was refused (401), from a client that's disabled or not
	// linked to the API.
	RefusalInvalidToken = "invalid_token"
	// RefusalInsufficientScope: the client lacks the scope the call needs (403).
	RefusalInsufficientScope = "insufficient_scope"
	// RefusalAdminAccount: an admin's account; only another admin manages it (403).
	RefusalAdminAccount = "admin_account"
	// RefusalNotFound: there's no such account or organization (404).
	RefusalNotFound = "not_found"
	// RefusalNotDisabled: an enable for an account that isn't disabled (409).
	RefusalNotDisabled = "not_disabled"
	// RefusalDisabledByAdmin: an enable for an account an admin disabled on the admin pages (409).
	RefusalDisabledByAdmin = "disabled_by_admin"
	// RefusalTooManyPending: this service already has 100 requests waiting (429).
	RefusalTooManyPending = "too_many_pending"
	// RefusalInvalidRequest: something in the call was wrong (400); the message says what.
	RefusalInvalidRequest = "invalid_request"
	// RefusalNotThePlatform: the organization API, from a client that isn't the platform's,
	// or with none chosen (403).
	RefusalNotThePlatform = "not_the_platform"
	// RefusalExists: an organization with this id exists already (409).
	RefusalExists = "exists"
	// RefusalDomainTaken: another organization claims one of these domains (409).
	RefusalDomainTaken = "domain_taken"
	// RefusalDisabledElsewhere: an enable for an account this organization didn't disable (409).
	RefusalDisabledElsewhere = "disabled_elsewhere"
)

// Error is what the management API refused, or that it didn't answer. Its message never holds
// the token. A setting or an argument that's wrong is a *nextidp.Error with
// nextidp.CodeMisconfigured instead.
type Error struct {
	Code nextidp.ErrorCode
	// Refusal is the code the API answered with, for CodeRefused.
	Refusal string
	// Status is the HTTP status the API answered with, when it answered.
	Status  int
	Message string
}

func (e *Error) Error() string { return "nextidp: " + string(e.Code) + ": " + e.Message }

func unavailable() *Error {
	return &Error{Code: CodeUnavailable, Message: "The management API didn't answer."}
}

func refusalOf(a answer) *Error {
	var data struct {
		Error       string `json:"error"`
		Description string `json:"error_description"`
	}
	_ = json.Unmarshal(a.body, &data)
	code := data.Error
	if code == "" {
		code = fmt.Sprintf("http_%d", a.status)
	}
	description := data.Description
	if description == "" {
		description = "No description."
	}
	return &Error{
		Code:    CodeRefused,
		Refusal: code,
		Status:  a.status,
		Message: "The management API refused the call (" + code + "): " + description,
	}
}

// An account's Status.
const (
	StatusActive      = "active"
	StatusDisabled    = "disabled"
	StatusUnconfirmed = "unconfirmed"
)

// User is an account as the API shows it: no secrets, no reason an admin wrote.
type User struct {
	ID            string `json:"id"`
	Email         string `json:"email"`
	Name          string `json:"name"`
	EmailVerified bool   `json:"emailVerified"`
	// Status is StatusActive, StatusDisabled or StatusUnconfirmed.
	Status string `json:"status"`
	// DisabledUntil is when a disabled account opens again; nil when it's until enabled, or
	// not disabled.
	DisabledUntil    *time.Time `json:"disabledUntil"`
	TwoFactorEnabled bool       `json:"twoFactorEnabled"`
	CreatedAt        time.Time  `json:"createdAt"`
	// LastActiveAt is when one of its sessions was last used; nil when none is left.
	LastActiveAt *time.Time `json:"lastActiveAt"`
}

// A Request's Action.
const (
	ActionSignOut = "user.sign_out"
	ActionDisable = "user.disable"
	ActionEnable  = "user.enable"
)

// A Request's Status: pending until an admin decides; approved is done; denied comes with the
// admin's Note, if any; expired after 7 days without a decision; failed when it was approved
// but something had changed (Problem says what).
const (
	RequestPending  = "pending"
	RequestApproved = "approved"
	RequestDenied   = "denied"
	RequestExpired  = "expired"
	RequestFailed   = "failed"
)

// Request is one this service filed, as the API shows it.
type Request struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	UserID string `json:"userId"`
	Status string `json:"status"`
	// Until is, for a disable, when the account opens again; nil is until enabled.
	Until *time.Time `json:"until"`
	// Note is what the deciding admin wrote, if anything.
	Note string `json:"note"`
	// Problem is why an approved request couldn't be done, when it failed.
	Problem   string     `json:"problem"`
	CreatedAt time.Time  `json:"createdAt"`
	ExpiresAt time.Time  `json:"expiresAt"`
	DecidedAt *time.Time `json:"decidedAt"`
}

// RequestPage is one page of this service's requests, newest first.
type RequestPage struct {
	Requests  []Request `json:"requests"`
	Page      int       `json:"page"`
	PageCount int       `json:"pageCount"`
	Total     int       `json:"total"`
}

// DNSRecord is a TXT record to publish: Name is the host, Value the text.
type DNSRecord struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Domain is one of an organization's email domains, and the DNS record that proves it.
type Domain struct {
	Domain   string    `json:"domain"`
	Verified bool      `json:"verified"`
	Record   DNSRecord `json:"record"`
}

// Organization is one as the organization API shows it, under the platform's own id.
type Organization struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Domains []Domain `json:"domains"`
	// RequireSSO: its managed accounts must sign in through its company sign-in, once that's on.
	RequireSSO bool `json:"requireSso"`
	// RequireTwoFactor: its managed accounts must have two-factor, unless they sign in through
	// its company sign-in.
	RequireTwoFactor bool      `json:"requireTwoFactor"`
	CreatedAt        time.Time `json:"createdAt"`
}

// NewOrganization is what [Organizations.Create] makes.
type NewOrganization struct {
	// ID is the platform's own id for it, a UUID: the auth server keeps it as the
	// organization's id.
	ID   string
	Name string
	// Domains are the email domains it claims, each to be proven with its DNS record. At most
	// ten, no free mail.
	Domains []string
}

// Settings is what [Organizations.Settings] changes; a nil field stays as it is.
type Settings struct {
	RequireSSO       *bool
	RequireTwoFactor *bool
}

// SetupLink is a single-use link for the organization's own admin to set up its company
// sign-in.
type SetupLink struct {
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// String keeps the link's token out of fmt.
func (l SetupLink) String() string {
	return fmt.Sprintf("{URL:%s ExpiresAt:%s}", withoutQuery(l.URL), l.ExpiresAt.Format(time.RFC3339))
}

// GoString keeps the link's token out of %#v.
func (l SetupLink) GoString() string { return "management.SetupLink" + l.String() }

// LogValue keeps the link's token out of slog.
func (l SetupLink) LogValue() slog.Value {
	return slog.GroupValue(slog.String("url", withoutQuery(l.URL)), slog.Time("expiresAt", l.ExpiresAt))
}

func withoutQuery(address string) string {
	parsed, err := url.Parse(address)
	if err != nil {
		return "[hidden]"
	}
	if parsed.RawQuery == "" && parsed.Fragment == "" {
		return parsed.String()
	}
	parsed.RawQuery, parsed.Fragment, parsed.RawFragment = "", "", ""
	return parsed.String() + "?[hidden]"
}

// DomainCheck is what checking an organization's DNS records found.
type DomainCheck struct {
	Organization Organization `json:"organization"`
	// Missing are the domains whose record wasn't there (yet).
	Missing []string `json:"missing"`
}

// AccountPage is one page of the accounts an organization manages, by email, 50 a page.
type AccountPage struct {
	Accounts  []User `json:"accounts"`
	Page      int    `json:"page"`
	PageCount int    `json:"pageCount"`
	Total     int    `json:"total"`
}

// Directory is an organization's directory sync: where its identity provider sends, and the
// token in force.
type Directory struct {
	// URL is the SCIM base URL to give the identity provider (Okta, Entra ID).
	URL string `json:"url"`
	// Token is the token in force, never the token itself; nil when there's none.
	Token *DirectoryTokenInfo `json:"token"`
}

// DirectoryTokenInfo is a directory sync token in force, without the token.
type DirectoryTokenInfo struct {
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	LastUsedAt *time.Time `json:"lastUsedAt"`
}

// DirectoryToken is a new directory sync token, shown once: give it to the identity provider.
// Printing it or logging it with slog leaves the token out.
type DirectoryToken struct {
	URL       string    `json:"url"`
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}

func (t DirectoryToken) String() string {
	return fmt.Sprintf("{URL:%s Token:[hidden] ExpiresAt:%s}", t.URL, t.ExpiresAt.Format(time.RFC3339))
}

// GoString keeps the token out of %#v.
func (t DirectoryToken) GoString() string { return "management.DirectoryToken" + t.String() }

// LogValue keeps the token out of slog.
func (t DirectoryToken) LogValue() slog.Value {
	return slog.GroupValue(slog.String("url", t.URL), slog.Time("expiresAt", t.ExpiresAt))
}

// DirectoryGroup is a group an organization's directory pushed over SCIM, to map to the
// platform's own roles.
type DirectoryGroup struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// ExternalID is the identity provider's own id for it, when it sent one.
	ExternalID string `json:"externalId"`
	// Members is how many members the directory pushed; the members listed are the managed
	// ones only.
	Members   int       `json:"members"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// GroupPage is one page of an organization's directory groups, by name, 50 a page.
type GroupPage struct {
	Groups    []DirectoryGroup `json:"groups"`
	Page      int              `json:"page"`
	PageCount int              `json:"pageCount"`
	Total     int              `json:"total"`
}

// GroupMembers is a directory group and one page of its members, as the account list shows
// accounts.
type GroupMembers struct {
	Group     DirectoryGroup `json:"group"`
	Accounts  []User         `json:"accounts"`
	Page      int            `json:"page"`
	PageCount int            `json:"pageCount"`
	Total     int            `json:"total"`
}
