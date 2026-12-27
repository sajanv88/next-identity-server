package nextidp

import (
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Config is what [New] takes. [ConfigFromEnv] fills it from the IDP_* variables; set a field
// after it to override one.
type Config struct {
	// Issuer is the auth server, also the OIDC issuer: https://auth.example.com (IDP_ISSUER).
	Issuer string
	// ClientID is this app's or service's client ID (IDP_CLIENT_ID).
	ClientID string
	// ClientSecret is a confidential client's secret (IDP_CLIENT_SECRET). Service tokens,
	// token exchange and introspection need it.
	ClientSecret string
	// Audience is, for an API that checks tokens, its own URI exactly as the auth server
	// lists it in OAUTH_RESOURCES (IDP_AUDIENCE). Every access token must name it in aud.
	// It's never taken from Resource: that's the API this app asks tokens for.
	Audience string
	// Resource is the API a service asks tokens for when a call names none (IDP_RESOURCE).
	Resource string
	// AcceptOwnTokens also accepts an opaque token that doesn't name Audience but was issued
	// to this very client. Off by default, so only tokens for this API pass.
	AcceptOwnTokens bool
	// ResourceMetadata publishes this API's protected resource metadata (RFC 9728), which
	// tells a client, an MCP client above all, which auth server to sign in with. Audience
	// must then be an http(s) URL. Nil is off (IDP_RESOURCE_METADATA=true turns it on).
	ResourceMetadata *ResourceMetadataConfig
	// AllowHTTP allows an http:// issuer that isn't on this machine (IDP_ALLOW_HTTP=true).
	// Without it, only localhost, 127.0.0.1, [::1] and *.localhost may use http.
	AllowHTTP bool
	// HTTPClient makes every request to the auth server. Default: one with a 10-second
	// timeout. Pass one to add a tracing transport.
	HTTPClient *http.Client
	// Logger gets error codes, never tokens or secrets. Default: slog.Default().
	Logger *slog.Logger

	// AppURL turns sign-in on: this app's own origin, https://app.example.com (IDP_APP_URL).
	// Requests are rebuilt on it, never on the Host header. ClientID and Secrets are then
	// required.
	AppURL string
	// Secrets encrypt this app's cookies, each at least 32 characters: the first encrypts and
	// every one decrypts, so a secret can be rotated (IDP_SECRET, comma-separated).
	Secrets []string
	// Scopes are what sign-in asks for; openid must be one. Default: openid profile email
	// offline_access (IDP_SCOPES, space-separated).
	Scopes []string
	// BasePath is where sign-in's routes live. Default /auth, so the redirect URI is
	// <AppURL>/auth/callback.
	BasePath string
	// AfterSignIn is where a sign-in lands when it wasn't asked to return somewhere. Default /.
	AfterSignIn string
	// AfterSignOut is where sign-out lands, and the post-logout redirect URI at the auth
	// server. Default /.
	AfterSignOut string
	// ErrorPath is where a failed sign-in lands, with ?error=<code> ([SignInError]). Default /.
	ErrorPath string
	// SignOutOfIdP signs out of the auth server too, by default; the sign-out form's
	// signOutOfIdp field can still choose.
	SignOutOfIdP bool
	// ReauthenticateAfterSignOut makes the next sign-in after a sign-out ask for the password
	// again (prompt=login).
	ReauthenticateAfterSignOut bool
	// Userinfo also reads the email, name and picture from userinfo after a sign-in, and
	// after a refresh that brings a new ID token.
	Userinfo bool
	// PushedAuthorization pushes each sign-in's parameters first (RFC 9126). Default: off.
	PushedAuthorization PushedAuthorization
	// SessionMaxAge is how long the session lasts without a refresh; each refresh renews it.
	// Default 7 days; at least a minute.
	SessionMaxAge time.Duration
	// CookiePrefix starts this app's cookie names. Default nextidp.
	CookiePrefix string
	// OnError is told about every sign-in, refresh or sign-out step that failed. Default: a
	// log line with its code.
	OnError func(*Error)
	// Store keeps sessions instead of their cookie, which then holds only a sealed reference:
	// a sign-out ends every copy of the cookie, and POST <BasePath>/backchannel-logout lets
	// the auth server end sessions. Default: none, the session is its cookie.
	Store SessionStore
}

// PushedAuthorization says when sign-in pushes its parameters to the auth server first.
type PushedAuthorization int

const (
	// PushedAuthorizationOff never pushes.
	PushedAuthorizationOff PushedAuthorization = iota
	// PushedAuthorizationAuto pushes when discovery advertises the endpoint.
	PushedAuthorizationAuto
	// PushedAuthorizationAlways always pushes; without the endpoint, sign-in answers 503 and
	// never falls back to an ordinary authorize request.
	PushedAuthorizationAlways
)

// DefaultScopes are what sign-in asks for without Scopes.
var DefaultScopes = []string{"openid", "profile", "email", "offline_access"}

// ResourceMetadataConfig is what the protected resource metadata lists besides the issuer.
type ResourceMetadataConfig struct {
	// Scopes are listed as scopes_supported; offline_access is left out.
	Scopes []string
	// Name is listed as resource_name.
	Name string
}

// ResourceMetadataPath is where RFC 9728 3.1 puts the document: between the host and the
// resource's own path.
const ResourceMetadataPath = "/.well-known/oauth-protected-resource"

// ConfigFromEnv reads the IDP_* variables. Blank ones count as unset.
func ConfigFromEnv() Config {
	get := func(name string) string { return strings.TrimSpace(os.Getenv(name)) }
	config := Config{
		Issuer:       get("IDP_ISSUER"),
		ClientID:     get("IDP_CLIENT_ID"),
		ClientSecret: get("IDP_CLIENT_SECRET"),
		Audience:     get("IDP_AUDIENCE"),
		Resource:     get("IDP_RESOURCE"),
		AllowHTTP:    get("IDP_ALLOW_HTTP") == "true",
		AppURL:       get("IDP_APP_URL"),
		Scopes:       strings.Fields(get("IDP_SCOPES")),
	}
	for _, secret := range strings.Split(get("IDP_SECRET"), ",") {
		if secret = strings.TrimSpace(secret); secret != "" {
			config.Secrets = append(config.Secrets, secret)
		}
	}
	if get("IDP_RESOURCE_METADATA") == "true" {
		config.ResourceMetadata = &ResourceMetadataConfig{}
	}
	return config
}

// settings are the checked Config, as nextidp uses it.
type settings struct {
	issuer          string
	clientID        string
	clientSecret    string
	audience        string
	resource        string
	acceptOwnTokens bool
	metadata        *metadataSettings
	signIn          *signInSettings
}

type signInSettings struct {
	appURL                string
	secrets               []string
	scope                 string
	basePath              string
	redirectURI           string
	afterSignIn           string
	afterSignOut          string
	postLogoutRedirectURI string
	errorPath             string
	signOutOfIdP          bool
	reauthenticate        bool
	userinfo              bool
	pushed                PushedAuthorization
	sessionMaxAge         time.Duration
	secure                bool
	cookies               cookieNames
	onError               func(*Error)
	store                 SessionStore
}

type cookieNames struct {
	session   string
	flow      string
	signedOut string
}

const (
	minSecretLength      = 32
	defaultSessionMaxAge = 7 * 24 * time.Hour
)

var (
	basePathPattern     = regexp.MustCompile(`^/[A-Za-z0-9._~-]+(?:/[A-Za-z0-9._~-]+)*$`)
	cookiePrefixPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,32}$`)
)

// signInOf checks sign-in's settings; config.AppURL is set.
func signInOf(config Config, clientID string, problems *[]string) *signInSettings {
	const label = "AppURL (IDP_APP_URL)"
	s := &signInSettings{
		basePath:       or(config.BasePath, "/auth"),
		signOutOfIdP:   config.SignOutOfIdP,
		reauthenticate: config.ReauthenticateAfterSignOut,
		userinfo:       config.Userinfo,
		pushed:         config.PushedAuthorization,
		sessionMaxAge:  config.SessionMaxAge,
		onError:        config.OnError,
		store:          config.Store,
	}
	u, err := url.Parse(strings.TrimSpace(config.AppURL))
	switch {
	case err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "":
		*problems = append(*problems, label+" must be a URL like https://app.example.com")
	case u.Scheme == "http" && !config.AllowHTTP && !isLoopback(u.Hostname()):
		*problems = append(*problems, label+" must be https, unless it's on this machine or AllowHTTP is set")
	case (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.User != nil:
		*problems = append(*problems, label+" must be an origin, like https://app.example.com")
	default:
		s.appURL = u.Scheme + "://" + hostOf(u)
	}
	if clientID == "" {
		*problems = append(*problems, "ClientID (IDP_CLIENT_ID) is required for sign-in")
	}
	for _, secret := range config.Secrets {
		if secret = strings.TrimSpace(secret); secret != "" {
			s.secrets = append(s.secrets, secret)
		}
	}
	if len(s.secrets) == 0 {
		*problems = append(*problems, "Secrets (IDP_SECRET) is required for sign-in")
	}
	for _, secret := range s.secrets {
		if len(secret) < minSecretLength {
			*problems = append(*problems, "each of Secrets (IDP_SECRET) must be at least 32 characters")
			break
		}
	}
	scopes := config.Scopes
	if len(scopes) == 0 {
		scopes = DefaultScopes
	}
	var unique []string
	for _, scope := range scopes {
		for _, each := range strings.Fields(scope) {
			if !slices.Contains(unique, each) {
				unique = append(unique, each)
			}
		}
	}
	if !slices.Contains(unique, "openid") {
		*problems = append(*problems, "Scopes (IDP_SCOPES) must include openid")
	}
	s.scope = strings.Join(unique, " ")
	if !basePathPattern.MatchString(s.basePath) {
		*problems = append(*problems, "BasePath must be a path like /auth, without a trailing slash")
	}
	path := func(value, name string) string {
		if value == "" {
			return "/"
		}
		safe, ok := safePath(value)
		if !ok {
			*problems = append(*problems, name+" must be a path of this app, like /dashboard")
			return "/"
		}
		return safe
	}
	s.afterSignIn = path(config.AfterSignIn, "AfterSignIn")
	s.afterSignOut = path(config.AfterSignOut, "AfterSignOut")
	s.errorPath = path(config.ErrorPath, "ErrorPath")
	if s.sessionMaxAge == 0 {
		s.sessionMaxAge = defaultSessionMaxAge
	}
	if s.sessionMaxAge < time.Minute {
		*problems = append(*problems, "SessionMaxAge must be at least a minute")
	}
	if s.pushed < PushedAuthorizationOff || s.pushed > PushedAuthorizationAlways {
		*problems = append(*problems, "PushedAuthorization must be Off, Auto or Always")
	}
	prefix := or(config.CookiePrefix, "nextidp")
	if !cookiePrefixPattern.MatchString(prefix) {
		*problems = append(*problems, "CookiePrefix may hold letters, digits, dots, dashes and underscores only")
	}
	s.secure = strings.HasPrefix(s.appURL, "https://")
	host, secure := "", ""
	if s.secure {
		host, secure = "__Host-", "__Secure-"
	}
	s.cookies = cookieNames{
		session:   host + prefix + ".session",
		flow:      host + prefix + ".flow",
		signedOut: secure + prefix + ".signed-out",
	}
	s.redirectURI = s.appURL + s.basePath + "/callback"
	s.postLogoutRedirectURI = s.appURL + s.afterSignOut
	return s
}

func or(value, fallback string) string {
	if value = strings.TrimSpace(value); value != "" {
		return value
	}
	return fallback
}

type metadataSettings struct {
	url    string
	path   string
	scopes []string
	name   string
}

var loopbackHosts = []string{"localhost", "127.0.0.1", "::1"}

func isLoopback(host string) bool {
	host = strings.ToLower(host)
	return slices.Contains(loopbackHosts, host) || strings.HasSuffix(host, ".localhost")
}

// check turns a Config into settings, or a misconfigured error naming every problem without
// repeating a value.
func check(config Config) (settings, error) {
	var problems []string
	s := settings{
		clientID:        strings.TrimSpace(config.ClientID),
		clientSecret:    strings.TrimSpace(config.ClientSecret),
		acceptOwnTokens: config.AcceptOwnTokens,
	}
	s.issuer = issuerOf(strings.TrimSpace(config.Issuer), config.AllowHTTP, &problems)
	if s.clientSecret != "" && s.clientID == "" {
		problems = append(problems, "ClientSecret (IDP_CLIENT_SECRET) needs ClientID (IDP_CLIENT_ID)")
	}
	s.audience = absoluteURI(strings.TrimSpace(config.Audience), "Audience (IDP_AUDIENCE)", &problems)
	s.resource = absoluteURI(strings.TrimSpace(config.Resource), "Resource (IDP_RESOURCE)", &problems)
	if config.ResourceMetadata != nil {
		s.metadata = metadataOf(s.audience, *config.ResourceMetadata, &problems)
	}
	if strings.TrimSpace(config.AppURL) != "" {
		s.signIn = signInOf(config, s.clientID, &problems)
	} else if config.Store != nil {
		problems = append(problems, "Store keeps sign-in's sessions, so it needs AppURL (IDP_APP_URL)")
	}
	if len(problems) > 0 {
		return settings{}, newError(CodeMisconfigured, "nextidp is misconfigured: "+strings.Join(problems, "; ")+".")
	}
	return s, nil
}

func issuerOf(value string, allowHTTP bool, problems *[]string) string {
	const label = "Issuer (IDP_ISSUER)"
	if value == "" {
		*problems = append(*problems, label+" is required")
		return ""
	}
	u, err := url.Parse(value)
	if err != nil || u.Host == "" {
		*problems = append(*problems, label+" must be a URL like https://auth.example.com")
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && scheme != "http" {
		*problems = append(*problems, label+" must be an http(s) URL")
		return ""
	}
	if scheme == "http" && !allowHTTP && !isLoopback(u.Hostname()) {
		*problems = append(*problems, label+" must be https, unless it's on this machine or AllowHTTP is set")
		return ""
	}
	if u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.User != nil {
		*problems = append(*problems, label+" must have no query, fragment or credentials")
		return ""
	}
	return withoutTrailingSlashes(scheme + "://" + hostOf(u) + u.EscapedPath())
}

// hostOf is the URL's host, lowercased, without its scheme's default port, as a browser's
// URL writes it.
func hostOf(u *url.URL) string {
	host := strings.ToLower(u.Host)
	port := u.Port()
	if (port == "443" && strings.EqualFold(u.Scheme, "https")) || (port == "80" && strings.EqualFold(u.Scheme, "http")) {
		host = strings.TrimSuffix(host, ":"+port)
	}
	return host
}

// absoluteURI keeps the value exactly as written: the auth server compares resources and
// audiences as strings, so https://api.example.com and https://api.example.com/ differ.
func absoluteURI(value, label string, problems *[]string) string {
	if value == "" {
		return ""
	}
	if !isAbsoluteURI(value) {
		*problems = append(*problems, label+" must be an absolute URI")
		return ""
	}
	return value
}

func isAbsoluteURI(value string) bool {
	if strings.ContainsAny(value, " \t\r\n") {
		return false
	}
	u, err := url.Parse(value)
	return err == nil && u.Scheme != "" && (u.Host != "" || u.Opaque != "" || u.Path != "")
}

func metadataOf(audience string, config ResourceMetadataConfig, problems *[]string) *metadataSettings {
	u, err := url.Parse(audience)
	if audience == "" || err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" ||
		u.RawQuery != "" || u.Fragment != "" {
		*problems = append(*problems,
			"ResourceMetadata needs Audience (IDP_AUDIENCE) to be an http(s) URL with no query, like https://mcp.example.com/mcp")
		return nil
	}
	path := ResourceMetadataPath + withoutTrailingSlashes(u.EscapedPath())
	var scopes []string
	for _, scope := range config.Scopes {
		scope = strings.TrimSpace(scope)
		if scope == "" || scope == "offline_access" || slices.Contains(scopes, scope) {
			continue
		}
		if strings.ContainsAny(scope, " \t\r\n") {
			*problems = append(*problems, "ResourceMetadata's scopes can't hold spaces")
			return nil
		}
		scopes = append(scopes, scope)
	}
	return &metadataSettings{
		url:    u.Scheme + "://" + hostOf(u) + path,
		path:   path,
		scopes: scopes,
		name:   strings.TrimSpace(config.Name),
	}
}

// withoutTrailingSlashes is a loop, not a regular expression: a regex over a run of slashes
// can take quadratic time on a request path made mostly of them.
func withoutTrailingSlashes(value string) string {
	end := len(value)
	for end > 0 && value[end-1] == '/' {
		end--
	}
	return value[:end]
}
