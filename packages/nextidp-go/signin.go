package nextidp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// An app's side of sign-in: its routes, its sessions and their refresh, on Request and
// Response, which the net/http and Fiber adapters convert to and from.

const (
	signedOutMaxAge     = 30 * 24 * time.Hour
	refreshShareFor     = 30 * time.Second
	refreshLeeway       = time.Minute
	notSetUpForSignIn   = "nextidp is misconfigured: sign-in needs AppURL (IDP_APP_URL), ClientID and Secrets."
	sessionStoreFailure = "The session couldn't be read. Try again in a moment."
)

// signInState is what sign-in keeps while the Idp lives.
type signInState struct {
	sealer  *sealer
	backend sessionBackend
	// store is the backend when sessions are in a store, which back-channel logout needs.
	store *storeBackend

	mu         sync.Mutex
	refreshing map[string]*sharedRefresh
}

type sharedRefresh struct {
	done   chan struct{}
	result *storedSession
	err    error
	until  time.Time
	// signedOut is set by a sign-out while the refresh is under way: it then answers with
	// errSignedOut, and the refresh token it got is revoked.
	signedOut bool
}

func newSignInState(i *Idp) *signInState {
	s := i.settings.signIn
	seal := newSealer(s.secrets)
	state := &signInState{
		sealer:     seal,
		backend:    &cookieBackend{idp: i, sealer: seal},
		refreshing: map[string]*sharedRefresh{},
	}
	if s.store != nil {
		state.store = newStoreBackend(i, seal, s.store)
		state.backend = state.store
	}
	return state
}

// CheckSignIn is nil when sign-in is set up: AppURL, ClientID and Secrets. Routes, Middleware
// and RequireSession call it and panic without it, which is a mistake to find at startup.
func (i *Idp) CheckSignIn() error {
	if i.settings.signIn == nil {
		return newError(CodeMisconfigured, notSetUpForSignIn)
	}
	return nil
}

func (i *Idp) mustSignIn() {
	if err := i.CheckSignIn(); err != nil {
		panic(err)
	}
}

// BasePath is where sign-in's routes live, like /auth; "" while sign-in isn't set up.
func (i *Idp) BasePath() string {
	if i.settings.signIn == nil {
		return ""
	}
	return i.settings.signIn.basePath
}

// IsSignInPath reports whether path is one of sign-in's: BasePath or below it.
func (i *Idp) IsSignInPath(path string) bool {
	base := i.BasePath()
	return base != "" && (path == base || strings.HasPrefix(path, base+"/"))
}

func (i *Idp) report(err error) {
	var e *Error
	if !errors.As(err, &e) {
		e = newError(CodeMisconfigured, "unexpected")
	}
	if s := i.settings.signIn; s != nil && s.onError != nil {
		s.onError(e)
		return
	}
	i.logger.Warn("nextidp: a sign-in step failed", "code", string(e.Code))
}

// Handle answers sign-in's routes under BasePath: GET login, GET callback, POST logout, POST
// refresh, and with a Store POST backchannel-logout. Anything else under it is 404, a wrong
// method 405. The adapters call it.
func (i *Idp) Handle(ctx context.Context, r Request) Response {
	if err := i.CheckSignIn(); err != nil {
		i.report(err)
		return plain(http.StatusInternalServerError, "Sign-in isn't set up.")
	}
	if len(r.Body) > MaxSignInFormBytes {
		return plain(http.StatusRequestEntityTooLarge, "Request too large")
	}
	u, err := url.ParseRequestURI(r.Target)
	if err != nil || !i.IsSignInPath(u.Path) {
		return plain(http.StatusNotFound, "Not found")
	}
	routes := map[string]struct {
		method string
		run    func(context.Context, Request, url.Values) Response
	}{
		"/login":    {http.MethodGet, i.login},
		"/callback": {http.MethodGet, i.callback},
		"/logout":   {http.MethodPost, i.logout},
		"/refresh":  {http.MethodPost, i.refreshRoute},
	}
	if i.signIn.store != nil {
		routes["/backchannel-logout"] = struct {
			method string
			run    func(context.Context, Request, url.Values) Response
		}{http.MethodPost, i.backchannelLogout}
	}
	route, ok := routes[strings.TrimPrefix(u.Path, i.settings.signIn.basePath)]
	if !ok {
		return plain(http.StatusNotFound, "Not found")
	}
	if !strings.EqualFold(r.Method, route.method) {
		response := plain(http.StatusMethodNotAllowed, "Method not allowed")
		response.Header.Set("Allow", route.method)
		return response
	}
	return route.run(ctx, r, u.Query())
}

// SessionState is a request's session after [Idp.ReadSession], and what the browser and the
// rest of the request should be told.
type SessionState struct {
	// Session is nil when signed out.
	Session *Session
	// SetCookies are for the response: a refreshed session, or an ended one expired.
	SetCookies []string
	// CookieHeader is the Cookie header the rest of this request should see: the one it came
	// with, unless SetCookies change it.
	CookieHeader string
}

// ReadSession is the request's session from its Cookie header, refreshed first when its
// access token expires within a minute. Use it where cookies can be written, before the
// response starts; the adapters' middleware does.
func (i *Idp) ReadSession(ctx context.Context, cookieHeader string) (SessionState, error) {
	state := SessionState{CookieHeader: cookieHeader}
	if err := i.CheckSignIn(); err != nil {
		return state, err
	}
	jar := parseCookies(cookieHeader)
	loaded, err := i.signIn.backend.load(ctx, jar)
	if err != nil {
		i.report(err)
		return state, err
	}
	if loaded == nil {
		return state, nil
	}
	stored := loaded.stored
	if stored.RefreshToken == "" || stored.expiresAt().Sub(i.now()) > refreshLeeway {
		state.Session = toSession(stored)
		return state, nil
	}
	fresh, written, err := i.refreshAndKeep(ctx, jar, loaded)
	if err != nil {
		i.report(err)
		if !refused(err) {
			if isStoreFailure(err) {
				return state, err
			}
			state.Session = toSession(stored)
			return state, nil
		}
		if elsewhere, err := i.refreshedElsewhere(ctx, jar, stored); err != nil || elsewhere != nil {
			if err != nil {
				return state, err
			}
			state.Session = toSession(elsewhere.stored)
			return state, nil
		}
		removed, err := i.signIn.backend.remove(ctx, jar)
		if err != nil {
			i.report(err)
			return state, err
		}
		state.SetCookies = removed
		state.CookieHeader = applySetCookies(cookieHeader, removed)
		return state, nil
	}
	state.Session = toSession(fresh)
	state.SetCookies = written
	state.CookieHeader = applySetCookies(cookieHeader, written)
	return state, nil
}

// refreshAndKeep refreshes a loaded session and keeps the result. A sign-out of the same
// session while it ran makes it a refusal, even once written.
func (i *Idp) refreshAndKeep(ctx context.Context, jar cookieJar, loaded *loadedSession) (*storedSession, []string, error) {
	fresh, err := i.refreshStored(ctx, loaded.stored)
	if err != nil {
		return nil, nil, err
	}
	written, err := i.signIn.backend.update(ctx, jar, loaded, fresh)
	if err != nil {
		return nil, nil, err
	}
	if i.signedOutSince(loaded.stored.RefreshToken) {
		return nil, nil, errSignedOut
	}
	return fresh, written, nil
}

// refreshedElsewhere is, after a refused refresh, the session as the store keeps it now, if
// another instance sharing the store refreshed it meanwhile; nil without a store, or after a
// sign-out.
func (i *Idp) refreshedElsewhere(ctx context.Context, jar cookieJar, stale *storedSession) (*loadedSession, error) {
	if i.signIn.store == nil || i.signedOutSince(stale.RefreshToken) {
		return nil, nil
	}
	latest, err := i.signIn.backend.load(ctx, jar)
	if err != nil {
		i.report(err)
		return nil, err
	}
	if latest == nil || latest.stored.RefreshToken == "" || latest.stored.RefreshToken == stale.RefreshToken {
		return nil, nil
	}
	return latest, nil
}

func isStoreFailure(err error) bool {
	var e *Error
	return errors.As(err, &e) && e.Code == CodeSessionStoreFailed
}

// refused is a refresh the auth server said no to (400 or 401): the session is over. Anything
// else (it didn't answer, it failed) keeps the session for another try.
func refused(err error) bool {
	var e *Error
	return errors.As(err, &e) && (e.Status == http.StatusBadRequest || e.Status == http.StatusUnauthorized)
}

// UserInfo is the userinfo endpoint's claims for an access token.
func (i *Idp) UserInfo(ctx context.Context, accessToken string) (map[string]any, error) {
	discovery, err := i.discovery(ctx)
	if err != nil {
		return nil, err
	}
	return i.fetchUserinfo(ctx, discovery, accessToken)
}

// SignInOption tunes [Idp.SignInPath].
type SignInOption func(url.Values)

// Prompt asks the auth server to prompt: login, consent, select_account or create (an
// invitation, which opens sign-up), space-separated. Anything else is left out.
func Prompt(prompt string) SignInOption {
	return func(q url.Values) { setIf(q, "prompt", promptFrom(prompt)) }
}

// LoginHint names who is signing in, usually their email: Next-Identity Server sends someone
// whose company signs them in straight there.
func LoginHint(hint string) SignInOption {
	return func(q url.Values) { setIf(q, "login_hint", loginHintFrom(hint)) }
}

// UILocales are the languages to show sign-in in, best first, like "nl-BE", "nl".
func UILocales(tags ...string) SignInOption {
	return func(q url.Values) { setIf(q, "ui_locales", uiLocalesFrom(splitEach(tags))) }
}

// Organization is the platform's id of the organization someone signs in to: the sign-in
// page shows its name and its company sign-in first.
func Organization(id string) SignInOption {
	return func(q url.Values) { setIf(q, "organization", organizationFrom(id)) }
}

// Reauthenticate(false) is for a "Create account" link, which mustn't ask for a password
// again after a sign-out.
func Reauthenticate(again bool) SignInOption {
	return func(q url.Values) {
		if !again {
			q.Set("reauthenticate", "false")
		} else {
			q.Del("reauthenticate")
		}
	}
}

func setIf(q url.Values, name, value string) {
	if value != "" {
		q.Set(name, value)
	}
}

func splitEach(values []string) []string {
	var out []string
	for _, value := range values {
		out = append(out, strings.Split(value, " ")...)
	}
	return out
}

// SignInPath is the path that starts a sign-in and comes back to returnTo, a path of this app
// ("" for AfterSignIn). It panics while sign-in isn't set up.
func (i *Idp) SignInPath(returnTo string, opts ...SignInOption) string {
	i.mustSignIn()
	query := url.Values{}
	if safe, ok := safePath(returnTo); ok {
		query.Set("returnTo", safe)
	}
	for _, opt := range opts {
		if opt != nil {
			opt(query)
		}
	}
	login := i.settings.signIn.basePath + "/login"
	if len(query) == 0 {
		return login
	}
	return login + "?" + query.Encode()
}

func randomToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func challengeFor(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (i *Idp) errorRedirect(code SignInError, setCookies []string) Response {
	s := i.settings.signIn
	target, err := url.Parse(s.appURL + s.errorPath)
	if err != nil {
		target, _ = url.Parse(s.appURL + "/")
	}
	query := target.Query()
	query.Set("error", string(code))
	target.RawQuery = query.Encode()
	return redirect(target.String(), http.StatusSeeOther, setCookies)
}

// fromThisApp is a POST's origin check: Origin is AppURL's, or, without Origin, the browser
// says the request is same-origin.
func (i *Idp) fromThisApp(r Request) bool {
	if origin := r.Header.Get("Origin"); origin != "" {
		return origin == i.settings.signIn.appURL
	}
	return r.Header.Get("Sec-Fetch-Site") == "same-origin"
}

// promptOf is the prompt for a sign-in, and the Set-Cookie that clears the signed-out marker
// once it's used up.
func (i *Idp) promptOf(jar cookieJar, query url.Values) (string, []string) {
	s := i.settings.signIn
	_, marked := jar.get(s.cookies.signedOut)
	clear := func() []string {
		return jar.clearCookie(s.cookies.signedOut, cookieOptions{secure: s.secure, path: s.basePath})
	}
	if asked := promptFrom(query.Get("prompt")); asked != "" {
		if marked && strings.Contains(" "+asked+" ", " login ") {
			return asked, clear()
		}
		return asked, nil
	}
	if query.Get("reauthenticate") == "false" || !marked {
		return "", nil
	}
	if s.reauthenticate {
		return "login", clear()
	}
	return "", clear()
}

func (i *Idp) login(ctx context.Context, r Request, query url.Values) Response {
	s := i.settings.signIn
	returnTo, ok := safePath(query.Get("returnTo"))
	if !ok {
		returnTo = s.afterSignIn
	}
	prompt, setCookies := i.promptOf(parseCookies(r.cookieHeader()), query)
	discovery, err := i.discovery(ctx)
	if err != nil {
		i.report(err)
		return unavailable()
	}
	f := flow{Verifier: randomToken(), State: randomToken(), Nonce: randomToken(), ReturnTo: returnTo}
	params := url.Values{
		"response_type":         {"code"},
		"client_id":             {i.settings.clientID},
		"redirect_uri":          {s.redirectURI},
		"scope":                 {s.scope},
		"state":                 {f.State},
		"nonce":                 {f.Nonce},
		"code_challenge":        {challengeFor(f.Verifier)},
		"code_challenge_method": {"S256"},
	}
	setIf(params, "resource", i.settings.resource)
	setIf(params, "prompt", prompt)
	setIf(params, "login_hint", loginHintFrom(query.Get("login_hint")))
	setIf(params, "ui_locales", uiLocalesFrom(strings.Split(query.Get("ui_locales"), " ")))
	setIf(params, "organization", organizationFrom(query.Get("organization")))
	location := withQuery(discovery.AuthorizationEndpoint, params)
	push := ""
	if s.pushed != PushedAuthorizationOff {
		push = discovery.PAREndpoint
	}
	if s.pushed == PushedAuthorizationAlways && push == "" {
		i.report(newError(CodePushedAuthorizationFailed,
			"PushedAuthorization is Always, and the auth server doesn't advertise pushed_authorization_request_endpoint."))
		return unavailable()
	}
	if push != "" {
		requestURI, err := i.pushAuthorization(ctx, push, params)
		if err != nil {
			i.report(err)
			return unavailable()
		}
		location = withQuery(discovery.AuthorizationEndpoint, url.Values{
			"client_id": {i.settings.clientID}, "request_uri": {requestURI},
		})
	}
	sealed, err := i.signIn.sealer.seal(f, purposeFlow, i.now(), flowMaxAge)
	if err != nil {
		i.report(err)
		return unavailable()
	}
	// With the request's cookies, so a flow cookie left by an earlier sign-in is replaced, chunks
	// and all, and never read in place of this one.
	flowCookie, _ := parseCookies(r.cookieHeader()).writeCookie(s.cookies.flow, sealed,
		cookieOptions{secure: s.secure, maxAge: int(flowMaxAge.Seconds())})
	return redirect(location, http.StatusFound, append(flowCookie, setCookies...))
}

func (i *Idp) callback(ctx context.Context, r Request, query url.Values) Response {
	s := i.settings.signIn
	jar := parseCookies(r.cookieHeader())
	done := jar.clearCookie(s.cookies.flow, cookieOptions{secure: s.secure})
	f := parseFlow(i.signIn.sealer.open(jar.readCookie(s.cookies.flow), purposeFlow, i.now()))
	if f == nil {
		return i.errorRedirect(SignInExpired, done)
	}
	if subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(f.State)) != 1 {
		return i.errorRedirect(SignInStateMismatch, done)
	}
	if refusal := query.Get("error"); refusal != "" {
		if refusal == "access_denied" {
			return i.errorRedirect(SignInAccessDenied, done)
		}
		return i.errorRedirect(SignInTokenFailed, done)
	}
	code := query.Get("code")
	if code == "" {
		return i.errorRedirect(SignInTokenFailed, done)
	}
	session, err := i.finishSignIn(ctx, jar, code, f)
	if err != nil {
		i.report(err)
		var e *Error
		if errors.As(err, &e) && e.Code == CodeInvalidIDToken {
			return i.errorRedirect(SignInInvalidIDToken, done)
		}
		return i.errorRedirect(SignInTokenFailed, done)
	}
	return redirect(s.appURL+f.ReturnTo, http.StatusFound, append(done, session...))
}

func (i *Idp) finishSignIn(ctx context.Context, jar cookieJar, code string, f *flow) ([]string, error) {
	discovery, err := i.discovery(ctx)
	if err != nil {
		return nil, err
	}
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"code_verifier": {f.Verifier},
		"redirect_uri":  {i.settings.signIn.redirectURI},
	}
	setIf(form, "resource", i.settings.resource)
	tokens, err := i.tokenRequest(ctx, form, CodeTokenFailed)
	if err != nil {
		return nil, err
	}
	if tokens.IDToken == "" {
		return nil, invalidIDToken("No ID token came back: was openid asked for?")
	}
	claims, err := i.verifyIDToken(ctx, discovery, tokens.IDToken, f.Nonce)
	if err != nil {
		return nil, err
	}
	p := i.profileFor(ctx, discovery, tokens.AccessToken, claims["sub"])
	return i.signIn.backend.create(ctx, jar, i.storedFrom(tokens, claims, nil, p))
}

func (i *Idp) logout(ctx context.Context, r Request, _ url.Values) Response {
	s := i.settings.signIn
	if !i.fromThisApp(r) {
		return plain(http.StatusForbidden, "Forbidden")
	}
	signOutOfIdP := s.signOutOfIdP
	switch r.form().Get("signOutOfIdp") {
	case "true":
		signOutOfIdP = true
	case "false":
		signOutOfIdP = false
	}
	jar := parseCookies(r.cookieHeader())
	loaded, err := i.signIn.backend.load(ctx, jar)
	if err != nil {
		i.report(err)
	}
	var revoke []string
	if loaded != nil && loaded.stored.RefreshToken != "" {
		// Before the remove, so a refresh finishing meanwhile sees the sign-out.
		revoke = append([]string{loaded.stored.RefreshToken}, i.endSharedRefreshes(loaded.stored.RefreshToken)...)
	}
	cleared, err := i.signIn.backend.remove(ctx, jar)
	if err != nil {
		i.report(err)
		return plain(http.StatusInternalServerError, sessionStoreFailure)
	}
	if s.reauthenticate {
		marker, _ := cookieJar{}.writeCookie(s.cookies.signedOut, "1",
			cookieOptions{secure: s.secure, maxAge: int(signedOutMaxAge.Seconds()), path: s.basePath})
		cleared = append(cleared, marker...)
	}
	home := s.appURL + s.afterSignOut
	discovery, err := i.discovery(ctx)
	if err != nil {
		i.report(err)
		return redirect(home, http.StatusSeeOther, cleared)
	}
	for _, token := range revoke {
		i.revoke(ctx, discovery, token)
	}
	if signOutOfIdP && loaded != nil && loaded.stored.IDToken != "" && discovery.EndSessionEndpoint != "" {
		location := withQuery(discovery.EndSessionEndpoint, url.Values{
			"id_token_hint":            {loaded.stored.IDToken},
			"client_id":                {i.settings.clientID},
			"post_logout_redirect_uri": {s.postLogoutRedirectURI},
		})
		return redirect(location, http.StatusSeeOther, cleared)
	}
	return redirect(home, http.StatusSeeOther, cleared)
}

// backchannelLogout is the auth server ending sessions (OIDC Back-Channel Logout 1.0): a POST
// from it, not a browser, so there's no Origin check; the signed logout token is the proof.
func (i *Idp) backchannelLogout(ctx context.Context, r Request, _ url.Values) Response {
	token := r.form().Get("logout_token")
	if token == "" {
		return jsonAnswer(http.StatusBadRequest, "invalid_request")
	}
	discovery, err := i.discovery(ctx)
	if err != nil {
		i.report(err)
		return jsonAnswer(http.StatusBadRequest, "invalid_request")
	}
	logout, err := i.verifyLogoutToken(ctx, discovery, token)
	if err != nil {
		i.report(err)
		return jsonAnswer(http.StatusBadRequest, "invalid_request")
	}
	if err := i.signIn.store.endIdPSession(ctx, logout); err != nil {
		i.report(err)
		return jsonAnswer(http.StatusInternalServerError, "server_error")
	}
	return jsonAnswer(http.StatusOK, "")
}

func jsonAnswer(status int, code string) Response {
	response := Response{
		Status: status,
		Header: http.Header{"Content-Type": {"application/json"}, "Cache-Control": {"no-store"}},
	}
	if code != "" {
		response.Body = []byte(`{"error":"` + code + `"}`)
	}
	return response
}

func (i *Idp) refreshRoute(ctx context.Context, r Request, _ url.Values) Response {
	s := i.settings.signIn
	if !i.fromThisApp(r) {
		return plain(http.StatusForbidden, "Forbidden")
	}
	returnTo, ok := safePath(r.form().Get("returnTo"))
	if !ok {
		returnTo = s.afterSignIn
	}
	jar := parseCookies(r.cookieHeader())
	loaded, err := i.signIn.backend.load(ctx, jar)
	if err != nil {
		i.report(err)
		return i.errorRedirect(SignInRefreshFailed, nil)
	}
	if loaded == nil || loaded.stored.RefreshToken == "" {
		return i.errorRedirect(SignInRefreshFailed, nil)
	}
	_, written, err := i.refreshAndKeep(ctx, jar, loaded)
	if err != nil {
		i.report(err)
		if !refused(err) {
			return i.errorRedirect(SignInRefreshFailed, nil)
		}
		if elsewhere, err := i.refreshedElsewhere(ctx, jar, loaded.stored); err == nil && elsewhere != nil {
			return redirect(s.appURL+returnTo, http.StatusSeeOther, nil)
		}
		removed, err := i.signIn.backend.remove(ctx, jar)
		if err != nil {
			i.report(err)
		}
		return i.errorRedirect(SignInRefreshFailed, removed)
	}
	return redirect(s.appURL+returnTo, http.StatusSeeOther, written)
}

func (i *Idp) storedFrom(tokens *tokenResponse, claims map[string]any, previous *storedSession, p *profile) *storedSession {
	lifetime := 0.0
	if tokens.ExpiresIn != nil {
		lifetime = *tokens.ExpiresIn
	}
	stored := &storedSession{
		Claims:               claims,
		AccessToken:          tokens.AccessToken,
		AccessTokenExpiresAt: float64(i.now().Unix()) + lifetime,
		RefreshToken:         tokens.RefreshToken,
		IDToken:              tokens.IDToken,
		Scope:                tokens.Scope,
		Profile:              p,
	}
	if previous != nil {
		stored.RefreshToken = or(stored.RefreshToken, previous.RefreshToken)
		stored.IDToken = or(stored.IDToken, previous.IDToken)
		stored.Scope = or(stored.Scope, previous.Scope)
		if stored.Profile == nil {
			stored.Profile = previous.Profile
		}
	}
	return stored
}

// profileFor is the email, name and picture from userinfo, when Userinfo is on. Best effort: a
// failure is reported and gives nothing, and so does an answer about anyone but sub (OIDC
// Core 5.3.4).
func (i *Idp) profileFor(ctx context.Context, discovery *discoveryDocument, accessToken string, sub any) *profile {
	if !i.settings.signIn.userinfo {
		return nil
	}
	answer, err := i.fetchUserinfo(ctx, discovery, accessToken)
	if err != nil {
		i.report(err)
		return nil
	}
	if subject, ok := sub.(string); !ok || answer["sub"] != subject {
		i.report(newError(CodeUserinfoFailed, "The userinfo answer is for another subject."))
		return nil
	}
	return profileFrom(answer)
}

// refreshStored is new tokens for a session. The auth server rotates refresh tokens, so
// requests here that carry the same one share one refresh, and its result for 30 seconds.
func (i *Idp) refreshStored(ctx context.Context, stored *storedSession) (*storedSession, error) {
	token := stored.RefreshToken
	if token == "" {
		return nil, newError(CodeRefreshFailed, "There's no refresh token.")
	}
	s := i.signIn
	s.mu.Lock()
	s.prune(i.now())
	entry, shared := s.refreshing[token]
	if !shared {
		entry = &sharedRefresh{done: make(chan struct{})}
		s.refreshing[token] = entry
	}
	s.mu.Unlock()
	if shared {
		select {
		case <-entry.done:
			return entry.result, entry.err
		case <-ctx.Done():
			return nil, newError(CodeRefreshFailed, "The request was cancelled.")
		}
	}
	// Not this request's context: others wait on this refresh, and once the auth server has
	// rotated the token, its answer must not be lost.
	detached := context.WithoutCancel(ctx)
	fresh, err := i.refreshed(detached, stored, token)
	s.mu.Lock()
	revoke := ""
	if entry.signedOut {
		if err == nil {
			revoke = fresh.RefreshToken
		}
		fresh, err = nil, errSignedOut
	}
	entry.result, entry.err = fresh, err
	switch {
	case entry.signedOut:
		entry.until = i.now().Add(refreshShareFor)
	case err != nil:
		delete(s.refreshing, token)
	default:
		entry.until = i.now().Add(refreshShareFor)
	}
	// Finished under the lock, so a sign-out sees it either under way (and marks it) or done.
	close(entry.done)
	s.mu.Unlock()
	if revoke != "" {
		if discovery, err := i.discovery(detached); err == nil {
			i.revoke(detached, discovery, revoke)
		}
	}
	return fresh, err
}

// signedOutSince reports whether the session holding token signed out here since its refresh
// began.
func (i *Idp) signedOutSince(token string) bool {
	if token == "" {
		return false
	}
	s := i.signIn
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.refreshing[token]
	return ok && (entry.signedOut || entry.err == errSignedOut)
}

// errSignedOut is what a shared refresh answers once its session signed out: a refusal, so the
// session ends wherever its old cookie is still sent.
var errSignedOut = &Error{Code: CodeRefreshFailed, Message: "The session was signed out.", Status: http.StatusUnauthorized}

// endSharedRefreshes ends what refresh sharing keeps for a session that signs out with token.
// Every refresh linked to it, before or after, is replaced by a refusal until it would have
// been dropped anyway, and one still under way is marked to answer with the refusal when it
// finishes; without this, an old cookie would get the refreshed session for 30 seconds after
// the sign-out. It returns the chain's other refresh tokens, to revoke as well.
func (i *Idp) endSharedRefreshes(token string) []string {
	s := i.signIn
	s.mu.Lock()
	defer s.mu.Unlock()
	s.prune(i.now())
	chain := map[string]bool{token: true}
	for grown := true; grown; {
		grown = false
		for key, entry := range s.refreshing {
			next := resultToken(entry)
			if !chain[key] && (next == "" || !chain[next]) {
				continue
			}
			for _, linked := range []string{key, next} {
				if linked != "" && !chain[linked] {
					chain[linked], grown = true, true
				}
			}
		}
	}
	signedOut := &sharedRefresh{done: make(chan struct{}), err: errSignedOut, until: i.now().Add(refreshShareFor)}
	close(signedOut.done)
	// Under every token of the chain, the signing-out one too: a request still carrying one is
	// refused here, even before the revocations reach the auth server.
	for linked := range chain {
		if entry, ok := s.refreshing[linked]; ok && !finished(entry) {
			entry.signedOut = true
			continue
		}
		s.refreshing[linked] = signedOut
	}
	var others []string
	for linked := range chain {
		if linked != token {
			others = append(others, linked)
		}
	}
	return others
}

// prune drops what's past its 30 seconds; a refresh under way has no end yet and stays. The
// caller holds mu.
func (s *signInState) prune(now time.Time) {
	for key, entry := range s.refreshing {
		if !entry.until.IsZero() && !now.Before(entry.until) {
			delete(s.refreshing, key)
		}
	}
}

// resultToken is the refresh token a finished refresh got, or "".
func resultToken(entry *sharedRefresh) string {
	if !finished(entry) || entry.result == nil {
		return ""
	}
	return entry.result.RefreshToken
}

func finished(entry *sharedRefresh) bool {
	select {
	case <-entry.done:
		return true
	default:
		return false
	}
}

func (i *Idp) refreshed(ctx context.Context, stored *storedSession, token string) (*storedSession, error) {
	discovery, err := i.discovery(ctx)
	if err != nil {
		return nil, err
	}
	form := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {token}}
	setIf(form, "resource", i.settings.resource)
	tokens, err := i.tokenRequest(ctx, form, CodeRefreshFailed)
	if err != nil {
		return nil, err
	}
	claims := stored.Claims
	var p *profile
	if tokens.IDToken != "" {
		fresh, err := i.verifyIDToken(ctx, discovery, tokens.IDToken, "")
		if err != nil {
			return nil, err
		}
		if fresh["sub"] != stored.Claims["sub"] {
			return nil, &Error{Code: CodeRefreshFailed, Message: "The refreshed ID token is for someone else.", Status: http.StatusUnauthorized}
		}
		// An issuer may leave sid out on refresh; back-channel logout still needs it.
		if _, ok := fresh["sid"]; !ok {
			if sid, ok := stored.Claims["sid"]; ok {
				fresh["sid"] = sid
			}
		}
		claims = fresh
		p = i.profileFor(ctx, discovery, tokens.AccessToken, fresh["sub"])
	}
	return i.storedFrom(tokens, claims, stored, p), nil
}

// loadedSession is a session as read; id and createdAt are the store's, with one.
type loadedSession struct {
	stored    *storedSession
	id        string
	createdAt int64
}

// sessionBackend is where sessions are kept: their own cookie, or a store.
type sessionBackend interface {
	load(ctx context.Context, jar cookieJar) (*loadedSession, error)
	create(ctx context.Context, jar cookieJar, stored *storedSession) ([]string, error)
	update(ctx context.Context, jar cookieJar, loaded *loadedSession, stored *storedSession) ([]string, error)
	remove(ctx context.Context, jar cookieJar) ([]string, error)
}

// cookieBackend keeps the session sealed in its own cookie.
type cookieBackend struct {
	idp    *Idp
	sealer *sealer
}

func (b *cookieBackend) options() cookieOptions {
	s := b.idp.settings.signIn
	return cookieOptions{secure: s.secure, maxAge: int(s.sessionMaxAge.Seconds())}
}

func (b *cookieBackend) load(_ context.Context, jar cookieJar) (*loadedSession, error) {
	s := b.idp.settings.signIn
	stored := parseStoredSession(b.sealer.open(jar.readCookie(s.cookies.session), purposeSession, b.idp.now()))
	if stored == nil {
		return nil, nil
	}
	return &loadedSession{stored: stored}, nil
}

func (b *cookieBackend) create(_ context.Context, jar cookieJar, stored *storedSession) ([]string, error) {
	s := b.idp.settings.signIn
	sealed, err := b.sealer.seal(stored, purposeSession, b.idp.now(), s.sessionMaxAge)
	if err != nil {
		return nil, err
	}
	written, err := jar.writeCookie(s.cookies.session, sealed, b.options())
	if err != nil {
		return nil, newError(CodeTokenFailed, "The session is too big to keep in cookies.")
	}
	return written, nil
}

func (b *cookieBackend) update(ctx context.Context, jar cookieJar, _ *loadedSession, stored *storedSession) ([]string, error) {
	return b.create(ctx, jar, stored)
}

func (b *cookieBackend) remove(_ context.Context, jar cookieJar) ([]string, error) {
	return jar.clearCookie(b.idp.settings.signIn.cookies.session, b.options()), nil
}
