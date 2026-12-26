package nextidp_test

import (
	"bytes"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

func TestLoginSendsTheBrowserToAuthorizeWithPKCEAStateAndANonce(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	response := b.get("/auth/login")
	target := location(t, response)
	if !strings.HasPrefix(target, issuer.URL+"/oauth2/authorize?") || response.Status != http.StatusFound {
		t.Fatalf("%d %s", response.Status, target)
	}
	q := queryOf(t, target)
	for name, want := range map[string]string{
		"response_type":         "code",
		"client_id":             fakeissuer.ClientID,
		"redirect_uri":          appURL + "/auth/callback",
		"scope":                 "openid profile email offline_access",
		"code_challenge_method": "S256",
	} {
		if q.Get(name) != want {
			t.Errorf("%s = %q, want %q", name, q.Get(name), want)
		}
	}
	if len(q.Get("state")) < 40 || len(q.Get("nonce")) < 40 || len(q.Get("code_challenge")) != 43 || q.Get("state") == q.Get("nonce") {
		t.Errorf("state, nonce or challenge: %v", q)
	}
	cookie := response.Header.Get("Set-Cookie")
	if !strings.HasPrefix(cookie, flowCookie+"=") || !strings.Contains(cookie, "; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure") {
		t.Errorf("the flow cookie: %s", cookie)
	}
}

func TestSignInFinishesWithASessionBackWhereItStarted(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	response := signIn(t, b, issuer, "/auth/login?returnTo="+url.QueryEscape("/orders?x=1"))
	if got := location(t, response); got != appURL+"/orders?x=1" || response.Status != http.StatusFound {
		t.Fatalf("%d %s", response.Status, got)
	}
	if !b.has(session) || b.has(flowCookie) {
		t.Fatalf("cookies: %s", b.header())
	}
	s := sessionOf(t, b)
	if s == nil || s.User.ID != "user-1" || s.User.Email != "user-1@example.test" || !s.CanRefresh ||
		s.AccessToken == "" || s.Scope != "openid profile email offline_access" {
		t.Fatalf("%+v", s)
	}
	form := issuer.TokenForm(0)
	if form.Get("grant_type") != "authorization_code" || form.Get("code_verifier") == "" ||
		form.Get("redirect_uri") != appURL+"/auth/callback" || form.Has("client_id") {
		t.Fatalf("the code grant: %v", form)
	}
}

func TestSignInLandsOnAfterSignInAndNeverLeavesTheApp(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, func(c *nextidp.Config) { c.AfterSignIn = "/home" })
	for _, returnTo := range []string{"", "//evil.example", "https://evil.example", "/.//evil.example", "/a/..//evil.example"} {
		b := newBrowser(t, a)
		target := "/auth/login"
		if returnTo != "" {
			target += "?returnTo=" + url.QueryEscape(returnTo)
		}
		if got := location(t, signIn(t, b, issuer, target)); got != appURL+"/home" {
			t.Errorf("returnTo %q landed on %s", returnTo, got)
		}
	}
}

func TestAPublicClientNamesItselfInTheForm(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) {
		c.ClientID, c.ClientSecret = fakeissuer.PublicClientID, ""
	}))
	if got := location(t, signIn(t, b, issuer, "/auth/login")); got != appURL+"/" {
		t.Fatal(got)
	}
	if form := issuer.TokenForm(0); form.Get("client_id") != fakeissuer.PublicClientID {
		t.Fatalf("%v", form)
	}
}

func TestTheCallbackRefuses(t *testing.T) {
	cases := map[string]struct {
		prepare func(*fakeissuer.Issuer)
		answer  func(t *testing.T, b *browser, issuer *fakeissuer.Issuer) nextidp.Response
		want    nextidp.SignInError
	}{
		"an answer without this browser's sign-in cookie": {
			answer: func(t *testing.T, b *browser, issuer *fakeissuer.Issuer) nextidp.Response {
				back := issuer.Authorize(location(t, b.get("/auth/login")))
				b.cookies, b.names = map[string]string{}, nil
				return b.get(back)
			},
			want: nextidp.SignInExpired,
		},
		"another state": {
			answer: func(t *testing.T, b *browser, issuer *fakeissuer.Issuer) nextidp.Response {
				back := issuer.Authorize(location(t, b.get("/auth/login")))
				return b.get(strings.Replace(back, "state=", "state=x", 1))
			},
			want: nextidp.SignInStateMismatch,
		},
		"a no from the person": {
			answer: func(t *testing.T, b *browser, issuer *fakeissuer.Issuer) nextidp.Response {
				state := queryOf(t, location(t, b.get("/auth/login"))).Get("state")
				return b.get("/auth/callback?error=access_denied&state=" + url.QueryEscape(state))
			},
			want: nextidp.SignInAccessDenied,
		},
		"another error": {
			answer: func(t *testing.T, b *browser, issuer *fakeissuer.Issuer) nextidp.Response {
				state := queryOf(t, location(t, b.get("/auth/login"))).Get("state")
				return b.get("/auth/callback?error=server_error&state=" + url.QueryEscape(state))
			},
			want: nextidp.SignInTokenFailed,
		},
		"a refused code": {
			prepare: func(issuer *fakeissuer.Issuer) { issuer.TokenRefusal = "invalid_grant" },
			want:    nextidp.SignInTokenFailed,
		},
		"a forged ID token": {
			prepare: func(issuer *fakeissuer.Issuer) { issuer.ForgeIDTokens.Store(true) },
			want:    nextidp.SignInInvalidIDToken,
		},
		"another sign-in's nonce": {
			answer: func(t *testing.T, b *browser, issuer *fakeissuer.Issuer) nextidp.Response {
				other := "another"
				return signIn(t, b, issuer, "/auth/login", func(g *fakeissuer.Grant) { g.Nonce = &other })
			},
			want: nextidp.SignInInvalidIDToken,
		},
		"an ID token not valid yet": {
			prepare: func(issuer *fakeissuer.Issuer) {
				issuer.IDTokenClaims = map[string]any{"nbf": time.Now().Add(5 * time.Minute).Unix()}
			},
			want: nextidp.SignInInvalidIDToken,
		},
		"an ID token from another issuer": {
			prepare: func(issuer *fakeissuer.Issuer) {
				issuer.IDTokenClaims = map[string]any{"iss": "https://elsewhere.test"}
			},
			want: nextidp.SignInInvalidIDToken,
		},
		"an expired ID token": {
			prepare: func(issuer *fakeissuer.Issuer) {
				issuer.IDTokenClaims = map[string]any{"exp": time.Now().Add(-time.Minute).Unix()}
			},
			want: nextidp.SignInInvalidIDToken,
		},
		"an access token as the ID token": {
			prepare: func(issuer *fakeissuer.Issuer) { issuer.IDTokenTyp = "at+jwt" },
			want:    nextidp.SignInInvalidIDToken,
		},
		"an ID token for another client": {
			prepare: func(issuer *fakeissuer.Issuer) { issuer.IDTokenClaims = map[string]any{"aud": "someone-else"} },
			want:    nextidp.SignInInvalidIDToken,
		},
		"an ID token with another azp": {
			prepare: func(issuer *fakeissuer.Issuer) {
				issuer.IDTokenClaims = map[string]any{"aud": []any{fakeissuer.ClientID, "other"}, "azp": "other"}
			},
			want: nextidp.SignInInvalidIDToken,
		},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			issuer := fakeissuer.New(t)
			if c.prepare != nil {
				c.prepare(issuer)
			}
			b := newBrowser(t, newApp(t, issuer))
			answer := c.answer
			if answer == nil {
				answer = func(t *testing.T, b *browser, issuer *fakeissuer.Issuer) nextidp.Response {
					return signIn(t, b, issuer, "/auth/login")
				}
			}
			response := answer(t, b, issuer)
			if got := location(t, response); got != appURL+"/?error="+string(c.want) {
				t.Fatalf("landed on %s", got)
			}
			if b.has(session) || b.has(flowCookie) {
				t.Fatalf("cookies left: %s", b.header())
			}
		})
	}
}

func TestASignInReplacesAFlowCookieAnEarlierOneLeft(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	b.get("/auth/login") // abandoned: its flow cookie stays whole
	long := "/search?q=" + strings.Repeat("a", 4000)
	response := signIn(t, b, issuer, "/auth/login?returnTo="+url.QueryEscape(long))
	if got := location(t, response); got != appURL+long {
		t.Fatalf("landed on %.80s", got)
	}
}

func TestTheErrorLandsInErrorPathsQuery(t *testing.T) {
	cases := map[string]string{
		"/oops?lang=nl#top":   appURL + "/oops?error=expired&lang=nl#top",
		"/oops?error=earlier": appURL + "/oops?error=expired",
		"/":                   appURL + "/?error=expired",
	}
	for errorPath, want := range cases {
		issuer := fakeissuer.New(t)
		b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) { c.ErrorPath = errorPath }))
		if got := location(t, b.get("/auth/callback?state=x&code=y")); got != want {
			t.Errorf("ErrorPath %s: %s, want %s", errorPath, got, want)
		}
	}
}

func TestAFailedRevocationIsReportedAndTheSessionStillEnds(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.RevocationStatus = http.StatusServiceUnavailable
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	if got := location(t, b.post("/auth/logout", nil)); got != appURL+"/" || b.has(session) {
		t.Fatalf("%s, cookies %s", got, b.header())
	}
	if !slices.Contains(a.codes(), nextidp.CodeRevocationFailed) {
		t.Fatalf("reported %v", a.codes())
	}
}

func TestTheSessionCookie(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	if sessionOf(t, newBrowser(t, a)) != nil {
		t.Error("a session without a cookie")
	}
	other := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) {
		c.Secrets = []string{"another secret that is at least thirty-two characters"}
	}))
	other.cookies, other.names = b.cookies, b.names
	if sessionOf(t, other) != nil {
		t.Error("a session sealed with another secret")
	}
	altered := newBrowser(t, a)
	altered.names = []string{session}
	altered.cookies = map[string]string{session: b.cookies[session][:len(b.cookies[session])-4] + "AAAA"}
	if sessionOf(t, altered) != nil {
		t.Error("an altered session")
	}

	rotated := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) {
		c.Secrets = []string{"a new secret that is at least thirty-two characters", testSecret}
	}))
	rotated.cookies, rotated.names = b.cookies, b.names
	if s := sessionOf(t, rotated); s == nil || s.User.ID != "user-1" {
		t.Error("a rotated secret lost the session")
	}
}

func TestABigSessionIsSplitAcrossCookiesAndReadBackWhole(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.IDTokenClaims = map[string]any{"groups": strings.Repeat("g", 6000)}
	b := newBrowser(t, newApp(t, issuer))
	signIn(t, b, issuer, "/auth/login")
	if b.has(session) || !b.has(session+".0") || !b.has(session+".1") {
		t.Fatalf("cookies: %v", b.names)
	}
	if s := sessionOf(t, b); s == nil || len(s.Claims["groups"].(string)) != 6000 {
		t.Fatal("the split session didn't read back")
	}
}

func TestRefreshRotatesTheRefreshTokenAndReturns(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	signIn(t, b, issuer, "/auth/login")
	before := sessionOf(t, b).AccessToken
	response := b.post("/auth/refresh", url.Values{"returnTo": {"/orders"}})
	if got := location(t, response); got != appURL+"/orders" || response.Status != http.StatusSeeOther {
		t.Fatalf("%d %s", response.Status, got)
	}
	if after := sessionOf(t, b); after == nil || after.AccessToken == before {
		t.Fatal("the session wasn't refreshed")
	}
	refreshes := 0
	for n := range issuer.Requests("/oauth2/token") {
		if issuer.TokenForm(n).Get("grant_type") == "refresh_token" {
			refreshes++
		}
	}
	if refreshes != 1 {
		t.Fatalf("%d refreshes", refreshes)
	}
}

func TestAPostFromAnotherSiteIsRefused(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	signIn(t, b, issuer, "/auth/login")
	for _, origin := range []string{"https://evil.example", "null", appURL + ".evil.example"} {
		b.origin = origin
		for _, route := range []string{"/auth/refresh", "/auth/logout"} {
			if got := b.post(route, nil); got.Status != http.StatusForbidden {
				t.Errorf("%s from %s: %d", route, origin, got.Status)
			}
		}
	}
	b.origin = ""
	if got := b.post("/auth/logout", nil); got.Status != http.StatusForbidden {
		t.Errorf("no Origin and no Sec-Fetch-Site: %d", got.Status)
	}
	if !b.has(session) {
		t.Fatal("a refused post ended the session")
	}
}

func TestARefreshedIDTokenForSomeoneElseEndsTheSession(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	signIn(t, b, issuer, "/auth/login")
	issuer.RefreshIDTokenSub = "someone-else"
	if got := location(t, b.post("/auth/refresh", nil)); got != appURL+"/?error=refresh_failed" {
		t.Fatal(got)
	}
	if b.has(session) {
		t.Fatal("the session outlived a refresh for someone else")
	}
}

func TestReadSessionRefreshesOnlyWhenTheAccessTokenIsAboutToExpire(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	state, err := a.ReadSession(ctx, b.header())
	if err != nil || state.Session == nil || len(state.SetCookies) != 0 || state.CookieHeader != b.header() {
		t.Fatalf("%v %+v", err, state)
	}
	a.clock.Advance(241 * time.Second)
	state, err = a.ReadSession(ctx, b.header())
	if err != nil || state.Session == nil || len(state.SetCookies) == 0 || !strings.Contains(state.CookieHeader, session+"=") {
		t.Fatalf("%v %+v", err, state)
	}
	if state.CookieHeader == b.header() {
		t.Fatal("the request still sees the old session")
	}
}

func TestRequestsWithTheSameRefreshTokenShareOneRefresh(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	a.clock.Advance(250 * time.Second)
	issuer.TokenDelay = 100 * time.Millisecond
	var wg sync.WaitGroup
	tokens := make([]string, 10)
	for n := range tokens {
		wg.Go(func() {
			state, err := a.ReadSession(ctx, b.header())
			if err != nil || state.Session == nil {
				t.Errorf("%v %+v", err, state)
				return
			}
			tokens[n] = state.Session.AccessToken
		})
	}
	wg.Wait()
	if got := issuer.Requests("/oauth2/token"); got != 2 {
		t.Fatalf("%d token requests: one code and one refresh expected", got)
	}
	for _, token := range tokens {
		if token != tokens[0] {
			t.Fatalf("different sessions came back: %q", tokens)
		}
	}
}

func TestASignOutEndsWhatRefreshSharingKeeps(t *testing.T) {
	for name, signOutWith := range map[string]string{"the refreshed cookie": "new", "the old cookie": "old"} {
		t.Run(name, func(t *testing.T) {
			issuer := fakeissuer.New(t)
			a := newApp(t, issuer)
			b := newBrowser(t, a)
			signIn(t, b, issuer, "/auth/login")
			old := b.header()
			a.clock.Advance(250 * time.Second)
			refreshed, err := a.ReadSession(ctx, old)
			if err != nil || len(refreshed.SetCookies) == 0 {
				t.Fatalf("no refresh: %v %+v", err, refreshed)
			}
			if signOutWith == "new" {
				b.take(nextidp.Response{Header: http.Header{"Set-Cookie": refreshed.SetCookies}})
			}
			b.post("/auth/logout", nil)
			if len(issuer.Revoked()) != 2 && signOutWith == "old" {
				t.Fatalf("revoked %v: the refreshed token outlived the sign-out", issuer.Revoked())
			}
			// The old cookie is due for a refresh, which sharing would answer with the refreshed
			// session. (The refreshed cookie itself stays valid until it expires, as any session
			// kept only in a cookie does; a store ends it everywhere.)
			state, err := a.ReadSession(ctx, old)
			if err != nil || state.Session != nil || len(state.SetCookies) == 0 {
				t.Fatalf("the cookie from before the refresh still signs in: %v %+v", err, state.Session)
			}
		})
	}
}

func TestASignOutEndsAWholeRefreshChain(t *testing.T) {
	for name, signOutWith := range map[string]int{"the first cookie": 0, "the last cookie": 2} {
		t.Run(name, func(t *testing.T) {
			issuer := fakeissuer.New(t)
			issuer.ExpiresIn = 30 // inside the minute before expiry, so every read refreshes
			a := newApp(t, issuer)
			b := newBrowser(t, a)
			signIn(t, b, issuer, "/auth/login")
			cookies := []string{b.header()}
			for range 2 {
				state, err := a.ReadSession(ctx, cookies[len(cookies)-1])
				if err != nil || len(state.SetCookies) == 0 {
					t.Fatalf("no refresh: %v", err)
				}
				cookies = append(cookies, state.CookieHeader)
			}
			out := newBrowser(t, a)
			out.take(nextidp.Response{Header: http.Header{"Set-Cookie": {strings.TrimPrefix(cookies[signOutWith], "")}}})
			out.names, out.cookies = []string{session}, map[string]string{session: strings.TrimPrefix(cookies[signOutWith], session+"=")}
			out.post("/auth/logout", nil)
			if got := len(issuer.Revoked()); got != 3 {
				t.Errorf("revoked %d of the chain's 3 refresh tokens: %v", got, issuer.Revoked())
			}
			for n, cookie := range cookies {
				if state, err := a.ReadSession(ctx, cookie); err != nil || state.Session != nil {
					t.Errorf("cookie %d still signs in after the sign-out: %v", n, err)
				}
			}
		})
	}
}

func TestACookieFromBeforeASignOutIsRefusedBeforeTheRevocationArrives(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.ExpiresIn = 30 // inside the minute before expiry, so the old cookie is due a refresh
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	old := b.header()
	issuer.RevocationStatus = http.StatusServiceUnavailable // the token stays good at the server
	b.post("/auth/logout", nil)
	if state, _ := a.ReadSession(ctx, old); state.Session != nil {
		t.Fatal("a copy of the signed-out cookie refreshed its way back in")
	}
}

func TestSignOutsDontPileUp(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer)
	for range 5 {
		b := newBrowser(t, a)
		signIn(t, b, issuer, "/auth/login")
		b.post("/auth/logout", nil)
		a.clock.Advance(31 * time.Second)
	}
	if kept := nextidp.SharedRefreshes(a.Idp); kept != 1 {
		t.Fatalf("%d refusals kept: past ones weren't dropped", kept)
	}
}

func TestASignOutWhileARefreshIsUnderWay(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.ExpiresIn = 30
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	old := b.header()
	// The refresh gets its new tokens at once, and its answer arrives after the sign-out.
	issuer.RefreshAnswerDelay = 300 * time.Millisecond
	read := make(chan nextidp.SessionState)
	go func() {
		state, _ := a.ReadSession(ctx, old)
		read <- state
	}()
	time.Sleep(100 * time.Millisecond)
	b.post("/auth/logout", nil)
	if state := <-read; state.Session != nil {
		t.Fatal("the refresh under way handed back a session after the sign-out")
	}
	if state, _ := a.ReadSession(ctx, old); state.Session != nil {
		t.Fatal("the old cookie signs in after the sign-out")
	}
	revoked := issuer.Revoked()
	if len(revoked) != 2 {
		t.Fatalf("revoked %v: the refresh token the refresh got outlived the sign-out", revoked)
	}
}

func TestARefreshKeepsTheSessionWhileTheServerIsDownAndEndsItOnARefusal(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	a.clock.Advance(250 * time.Second)
	issuer.Down.Store(true)
	state, err := a.ReadSession(ctx, b.header())
	if err != nil || state.Session == nil || len(state.SetCookies) != 0 {
		t.Fatalf("down: %v %+v", err, state)
	}
	issuer.Down.Store(false)
	issuer.TokenRefusal = "invalid_grant"
	state, err = a.ReadSession(ctx, b.header())
	if err != nil || state.Session != nil || len(state.SetCookies) == 0 || strings.Contains(state.CookieHeader, session) {
		t.Fatalf("refused: %v %+v", err, state)
	}
	if !slices.Contains(a.codes(), nextidp.CodeRefreshFailed) {
		t.Fatalf("reported %v", a.codes())
	}
}

func TestLogout(t *testing.T) {
	t.Run("revokes, clears and goes to AfterSignOut", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) { c.AfterSignOut = "/bye" }))
		signIn(t, b, issuer, "/auth/login")
		response := b.post("/auth/logout", nil)
		if got := location(t, response); got != appURL+"/bye" || response.Status != http.StatusSeeOther {
			t.Fatalf("%d %s", response.Status, got)
		}
		if b.has(session) || len(issuer.Revoked()) != 1 || !strings.HasPrefix(issuer.Revoked()[0], "refresh-") {
			t.Fatalf("cookies %s, revoked %v", b.header(), issuer.Revoked())
		}
	})
	t.Run("signs out of the auth server too with the ID token as the hint", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) { c.AfterSignOut = "/bye" }))
		signIn(t, b, issuer, "/auth/login")
		target := location(t, b.post("/auth/logout", url.Values{"signOutOfIdp": {"true"}}))
		q := queryOf(t, target)
		if !strings.HasPrefix(target, issuer.URL+"/oauth2/end-session?") || q.Get("id_token_hint") == "" ||
			q.Get("client_id") != fakeissuer.ClientID || q.Get("post_logout_redirect_uri") != appURL+"/bye" {
			t.Fatal(target)
		}
	})
	t.Run("follows SignOutOfIdP, and a false field wins", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		a := newApp(t, issuer, func(c *nextidp.Config) { c.SignOutOfIdP = true })
		b := newBrowser(t, a)
		signIn(t, b, issuer, "/auth/login")
		if got := location(t, b.post("/auth/logout", nil)); !strings.HasPrefix(got, issuer.URL+"/oauth2/end-session?") {
			t.Fatal(got)
		}
		b = newBrowser(t, a)
		signIn(t, b, issuer, "/auth/login")
		if got := location(t, b.post("/auth/logout", url.Values{"signOutOfIdp": {"false"}})); got != appURL+"/" {
			t.Fatal(got)
		}
	})
}

func TestRoutesAnswer405AndOtherwise404(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	if got := b.post("/auth/login", nil); got.Status != http.StatusMethodNotAllowed || got.Header.Get("Allow") != "GET" {
		t.Errorf("POST /auth/login: %d", got.Status)
	}
	if got := b.get("/auth/logout"); got.Status != http.StatusMethodNotAllowed || got.Header.Get("Allow") != "POST" {
		t.Errorf("GET /auth/logout: %d", got.Status)
	}
	for _, target := range []string{"/auth/other", "/auth", "/auth/", "/elsewhere", "/auth/login/extra"} {
		if got := b.get(target); got.Status != http.StatusNotFound {
			t.Errorf("%s: %d", target, got.Status)
		}
	}
	big := b.app.Handle(ctx, nextidp.Request{Method: http.MethodPost, Target: "/auth/logout", Body: bytes.Repeat([]byte("a"), nextidp.MaxSignInFormBytes+1)})
	if big.Status != http.StatusRequestEntityTooLarge {
		t.Errorf("a big form: %d", big.Status)
	}
}

func TestUserInfoAsksWithTheAccessToken(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer)
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	token := sessionOf(t, b).AccessToken
	claims, err := a.UserInfo(ctx, token)
	if err != nil || claims["email"] != "user-1@example.test" || issuer.UserinfoTokens()[0] != token {
		t.Fatalf("%v %v", err, claims)
	}
	issuer.UserinfoStatus = http.StatusUnauthorized
	if _, err := a.UserInfo(ctx, token); codeOf(err) != nextidp.CodeUserinfoFailed {
		t.Fatal(err)
	}
}

func TestPushedAuthorization(t *testing.T) {
	t.Run("Always pushes every parameter, and the browser carries two", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) {
			c.PushedAuthorization = nextidp.PushedAuthorizationAlways
		}))
		target := location(t, b.get("/auth/login?login_hint=pat@example.com&prompt=login&ui_locales=nl&organization=0f8fad5b-d9cb-469f-a165-70867728950e"))
		q := queryOf(t, target)
		if len(q) != 2 || q.Get("client_id") != fakeissuer.ClientID || !strings.HasPrefix(q.Get("request_uri"), "urn:ietf:params:oauth:request_uri:") {
			t.Fatalf("the browser carries %v", q)
		}
		pushed := issuer.PARForms[0]
		for _, name := range []string{"response_type", "redirect_uri", "scope", "state", "nonce", "code_challenge", "code_challenge_method", "login_hint", "prompt", "ui_locales", "organization"} {
			if pushed.Get(name) == "" {
				t.Errorf("%s wasn't pushed", name)
			}
		}
		if pushed.Has("client_secret") {
			t.Error("the secret went in the form")
		}
		if got := location(t, b.get(issuer.Authorize(target))); got != appURL+"/" {
			t.Fatal(got)
		}
	})
	t.Run("a refusal is 503, never an ordinary sign-in", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		issuer.PARRefusal = "invalid_request"
		a := newApp(t, issuer, func(c *nextidp.Config) { c.PushedAuthorization = nextidp.PushedAuthorizationAlways })
		if got := newBrowser(t, a).get("/auth/login"); got.Status != http.StatusServiceUnavailable {
			t.Fatalf("%d", got.Status)
		}
		if len(issuer.PARForms) != 1 || !slices.Contains(a.codes(), nextidp.CodePushedAuthorizationFailed) {
			t.Fatalf("%d pushes, reported %v", len(issuer.PARForms), a.codes())
		}
	})
	t.Run("Always without the endpoint is 503; Auto signs in the ordinary way", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		issuer.Offer("par", false)
		always := newApp(t, issuer, func(c *nextidp.Config) { c.PushedAuthorization = nextidp.PushedAuthorizationAlways })
		if got := newBrowser(t, always).get("/auth/login"); got.Status != http.StatusServiceUnavailable {
			t.Fatalf("%d", got.Status)
		}
		auto := newApp(t, issuer, func(c *nextidp.Config) { c.PushedAuthorization = nextidp.PushedAuthorizationAuto })
		if q := queryOf(t, location(t, newBrowser(t, auto).get("/auth/login"))); q.Get("state") == "" {
			t.Fatalf("%v", q)
		}
	})
	t.Run("Auto pushes when advertised, and Off never does", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		auto := newApp(t, issuer, func(c *nextidp.Config) { c.PushedAuthorization = nextidp.PushedAuthorizationAuto })
		if q := queryOf(t, location(t, newBrowser(t, auto).get("/auth/login"))); q.Get("request_uri") == "" {
			t.Fatalf("%v", q)
		}
		off := newApp(t, issuer)
		newBrowser(t, off).get("/auth/login")
		if len(issuer.PARForms) != 1 {
			t.Fatalf("%d pushes", len(issuer.PARForms))
		}
	})
}

func TestPromptAndTheSignedOutMarker(t *testing.T) {
	t.Run("none by default, each value once, nothing else from the query", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		b := newBrowser(t, newApp(t, issuer))
		if q := queryOf(t, location(t, b.get("/auth/login"))); q.Has("prompt") {
			t.Fatalf("%v", q)
		}
		q := queryOf(t, location(t, b.get("/auth/login?prompt=consent+login+consent&max_age=0&acr_values=x&scope=admin")))
		if q.Get("prompt") != "consent login" || q.Has("max_age") || q.Has("acr_values") || q.Get("scope") != "openid profile email offline_access" {
			t.Fatalf("%v", q)
		}
		if q := queryOf(t, location(t, b.get("/auth/login?prompt=none"))); q.Has("prompt") {
			t.Fatalf("none: %v", q)
		}
	})
	t.Run("after a sign-out, the next sign-in asks for the password once", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) { c.ReauthenticateAfterSignOut = true }))
		signIn(t, b, issuer, "/auth/login")
		response := b.post("/auth/logout", nil)
		marker := ""
		for _, line := range response.Header.Values("Set-Cookie") {
			if strings.HasPrefix(line, signedOut+"=1") {
				marker = line
			}
		}
		if !strings.Contains(marker, "Path=/auth;") || !strings.Contains(marker, "Max-Age=2592000") || !strings.HasSuffix(marker, "Secure") {
			t.Fatalf("the marker: %q", marker)
		}
		if q := queryOf(t, location(t, b.get("/auth/login?reauthenticate=false"))); q.Has("prompt") || !b.has(signedOut) {
			t.Fatalf("a sign-up link used the marker: %v", q)
		}
		if q := queryOf(t, location(t, b.get("/auth/login"))); q.Get("prompt") != "login" || b.has(signedOut) {
			t.Fatalf("after a sign-out: %v", q)
		}
		if q := queryOf(t, location(t, b.get("/auth/login"))); q.Has("prompt") {
			t.Fatalf("the marker was used twice: %v", q)
		}
	})
	t.Run("an app's own prompt uses the marker up only when it asks for login", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) { c.ReauthenticateAfterSignOut = true }))
		signIn(t, b, issuer, "/auth/login")
		b.post("/auth/logout", nil)
		if q := queryOf(t, location(t, b.get("/auth/login?prompt=consent"))); q.Get("prompt") != "consent" || !b.has(signedOut) {
			t.Fatalf("consent: %v, marker kept %v", q, b.has(signedOut))
		}
		if q := queryOf(t, location(t, b.get("/auth/login?prompt=login+consent"))); q.Get("prompt") != "login consent" || b.has(signedOut) {
			t.Fatalf("login: %v, marker kept %v", q, b.has(signedOut))
		}
	})
	t.Run("over http the marker has a plain name", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		a := newApp(t, issuer, func(c *nextidp.Config) {
			c.AppURL, c.ReauthenticateAfterSignOut = "http://localhost:3000", true
		})
		b := newBrowser(t, a)
		b.origin = "http://localhost:3000"
		authorize := location(t, b.get("/auth/login"))
		b.get(strings.TrimPrefix(issuer.Authorize(authorize), "http://localhost:3000"))
		if !b.has("nextidp.session") {
			t.Fatalf("cookies: %s", b.header())
		}
		response := b.post("/auth/logout", nil)
		if !slices.ContainsFunc(response.Header.Values("Set-Cookie"), func(line string) bool {
			return strings.HasPrefix(line, "nextidp.signed-out=1; Path=/auth;") && !strings.Contains(line, "Secure")
		}) {
			t.Fatalf("%v", response.Header.Values("Set-Cookie"))
		}
	})
}

func TestWhatLoginPassesOn(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	cases := []struct{ query, name, want string }{
		{"login_hint=+pat%40example.com+", "login_hint", "pat@example.com"},
		{"login_hint=pat%0A%40example.com", "login_hint", ""},
		{"ui_locales=nl-BE+nl+nl-BE", "ui_locales", "nl-BE nl"},
		{"ui_locales=nl+%3Cscript%3E", "ui_locales", ""},
		{"organization=0F8FAD5B-D9CB-469F-A165-70867728950E", "organization", "0f8fad5b-d9cb-469f-a165-70867728950e"},
		{"organization=acme", "organization", ""},
	}
	for _, c := range cases {
		q := queryOf(t, location(t, b.get("/auth/login?"+c.query)))
		if q.Get(c.name) != c.want || (c.want == "" && q.Has(c.name)) {
			t.Errorf("%s: %s = %q", c.query, c.name, q.Get(c.name))
		}
	}
}

func TestSignInPath(t *testing.T) {
	a := newApp(t, fakeissuer.New(t))
	cases := map[string]string{
		a.SignInPath(""):                          "/auth/login",
		a.SignInPath("//evil.example"):            "/auth/login",
		a.SignInPath("/orders?x=1"):               "/auth/login?returnTo=%2Forders%3Fx%3D1",
		a.SignInPath("/", nextidp.Prompt("none")): "/auth/login?returnTo=%2F",
		a.SignInPath("/", nextidp.Prompt("create"), nextidp.LoginHint(" pat@example.com "), nextidp.UILocales("nl-BE nl", "en"),
			nextidp.Organization("0F8FAD5B-D9CB-469F-A165-70867728950E"), nextidp.Reauthenticate(false)): "/auth/login?login_hint=pat%40example.com&organization=0f8fad5b-d9cb-469f-a165-70867728950e&prompt=create&reauthenticate=false&returnTo=%2F&ui_locales=nl-BE+nl+en",
	}
	for got, want := range cases {
		if got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}

func TestUserinfo(t *testing.T) {
	t.Run("is off by default", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		signIn(t, newBrowser(t, newApp(t, issuer)), issuer, "/auth/login")
		if got := issuer.Requests("/oauth2/userinfo"); got != 0 {
			t.Fatalf("%d", got)
		}
	})
	t.Run("wins over the ID token, keeping an email with its verification", func(t *testing.T) {
		issuer := fakeissuer.New(t)
		issuer.IDTokenClaims = map[string]any{"email_verified": true, "name": "From the token"}
		issuer.UserinfoAnswer = map[string]any{"sub": "user-1", "email": "new@example.test", "email_verified": false, "picture": "https://example.test/p.png"}
		b := newBrowser(t, newApp(t, issuer, func(c *nextidp.Config) { c.Userinfo = true }))
		signIn(t, b, issuer, "/auth/login")
		u := sessionOf(t, b).User
		if u.Email != "new@example.test" || u.EmailVerified == nil || *u.EmailVerified || u.Name != "From the token" || u.Picture != "https://example.test/p.png" {
			t.Fatalf("%+v", u)
		}
	})
	t.Run("signs in anyway when it fails or answers for someone else", func(t *testing.T) {
		for name, prepare := range map[string]func(*fakeissuer.Issuer){
			"fails": func(i *fakeissuer.Issuer) { i.UserinfoStatus = http.StatusInternalServerError },
			"someone else": func(i *fakeissuer.Issuer) {
				i.UserinfoAnswer = map[string]any{"sub": "user-2", "email": "x@example.test"}
			},
		} {
			issuer := fakeissuer.New(t)
			prepare(issuer)
			a := newApp(t, issuer, func(c *nextidp.Config) { c.Userinfo = true })
			b := newBrowser(t, a)
			signIn(t, b, issuer, "/auth/login")
			if s := sessionOf(t, b); s == nil || s.User.Email != "user-1@example.test" {
				t.Errorf("%s: %+v", name, s)
			}
			if !slices.Contains(a.codes(), nextidp.CodeUserinfoFailed) {
				t.Errorf("%s: reported %v", name, a.codes())
			}
		}
	})
}

func TestSignInSettings(t *testing.T) {
	_, err := nextidp.New(nextidp.Config{
		Issuer:        "https://auth.example.test",
		AppURL:        "https://app.example.test/path",
		Secrets:       []string{"too short"},
		Scopes:        []string{"profile"},
		BasePath:      "/auth/",
		AfterSignIn:   "https://evil.example",
		SessionMaxAge: time.Second,
		CookiePrefix:  "a b",
	})
	e := asError(t, err)
	for _, want := range []string{
		"AppURL (IDP_APP_URL) must be an origin", "ClientID (IDP_CLIENT_ID) is required for sign-in",
		"at least 32 characters", "must include openid", "BasePath must be a path", "AfterSignIn must be a path",
		"SessionMaxAge must be at least a minute", "CookiePrefix may hold",
	} {
		if !strings.Contains(e.Message, want) {
			t.Errorf("%q doesn't say %q", e.Message, want)
		}
	}
	if strings.Contains(e.Message, "too short") {
		t.Error("the message repeats a secret")
	}
	if _, err := nextidp.New(nextidp.Config{Issuer: "https://auth.example.test", ClientID: "c", AppURL: "http://app.localtest.me:3001", Secrets: []string{testSecret}}); err == nil {
		t.Error("an http AppURL off this machine without AllowHTTP")
	}

	api, _ := nextidp.New(nextidp.Config{Issuer: "https://auth.example.test"})
	if api.CheckSignIn() == nil || api.BasePath() != "" {
		t.Error("sign-in is on without AppURL")
	}
	defer func() {
		if recover() == nil {
			t.Error("Routes didn't panic without sign-in")
		}
	}()
	api.Routes()
}

func TestSignInSettingsFromEnv(t *testing.T) {
	t.Setenv("IDP_ISSUER", "https://auth.example.test")
	t.Setenv("IDP_CLIENT_ID", "web")
	t.Setenv("IDP_APP_URL", "https://app.example.test/")
	t.Setenv("IDP_SECRET", testSecret+" , "+strings.Repeat("b", 32))
	t.Setenv("IDP_SCOPES", "openid email")
	config := nextidp.ConfigFromEnv()
	if config.AppURL != "https://app.example.test/" || len(config.Secrets) != 2 || !slices.Equal(config.Scopes, []string{"openid", "email"}) {
		t.Fatalf("%+v", config)
	}
	idp, err := nextidp.New(config)
	if err != nil {
		t.Fatal(err)
	}
	if got := idp.SignInPath("/x"); got != "/auth/login?returnTo=%2Fx" {
		t.Fatal(got)
	}
}

func TestAFailedStepNeverReportsASecretOrAToken(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.TokenRefusal = "invalid_grant"
	a := newApp(t, issuer)
	signIn(t, newBrowser(t, a), issuer, "/auth/login")
	for _, e := range a.reported {
		text := fmt.Sprintf("%v %+v %#v", e, e, e)
		if strings.Contains(text, fakeissuer.ClientSecret) || strings.Contains(text, "a secret detail") || strings.Contains(text, "code-") {
			t.Fatalf("reported %s", text)
		}
	}
	if len(a.reported) == 0 {
		t.Fatal("nothing reported")
	}
}

func TestTheSessionStaysOutOfLogsAndPrints(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer))
	signIn(t, b, issuer, "/auth/login")
	s := sessionOf(t, b)
	for _, text := range []string{fmt.Sprintf("%v %+v %#v %s", s, s, s, s)} {
		if strings.Contains(text, s.AccessToken) {
			t.Fatalf("%s", text)
		}
	}
}
