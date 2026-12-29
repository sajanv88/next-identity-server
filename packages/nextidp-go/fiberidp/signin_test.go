package fiberidp_test

import (
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/recover"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/fiberidp"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

const (
	appURL     = "http://localhost:3000"
	testSecret = "a test secret that is at least thirty-two characters long"
)

func newSignInApp(t *testing.T, issuer *fakeissuer.Issuer, origin string, config ...fiber.Config) (*fiber.App, *nextidp.Idp) {
	t.Helper()
	idp, err := nextidp.New(nextidp.Config{
		Issuer:       issuer.URL,
		ClientID:     fakeissuer.ClientID,
		ClientSecret: fakeissuer.ClientSecret,
		AppURL:       origin,
		Secrets:      []string{testSecret},
	})
	if err != nil {
		t.Fatal(err)
	}
	app := fiber.New(config...)
	app.Use(fiberidp.Middleware(idp))
	app.Get("/", func(c fiber.Ctx) error {
		c.Set(fiber.HeaderCacheControl, "public, max-age=3600")
		if s := fiberidp.SessionFrom(c); s != nil && nextidp.SessionFrom(c.Context()) == s {
			return c.SendString("hello " + s.User.ID + " cookie:" + c.Get(fiber.HeaderCookie))
		}
		return c.SendString("signed out")
	})
	app.Get("/dashboard", fiberidp.RequireSession(idp), func(c fiber.Ctx) error {
		return c.SendString("dashboard of " + fiberidp.SessionFrom(c).User.ID)
	})
	app.Post("/dashboard", fiberidp.RequireSession(idp), func(c fiber.Ctx) error { return nil })
	return app, idp
}

// fiberBrowser keeps cookies across app.Test calls, as a browser does.
type fiberBrowser struct {
	t       *testing.T
	app     *fiber.App
	mu      sync.Mutex
	cookies map[string]string
}

func (b *fiberBrowser) header() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	var pairs []string
	for name, value := range b.cookies {
		pairs = append(pairs, name+"="+value)
	}
	return strings.Join(pairs, "; ")
}

func (b *fiberBrowser) do(method, target string, form url.Values) (*http.Response, string) {
	b.t.Helper()
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	request := httptest.NewRequest(method, strings.TrimPrefix(target, appURL), body)
	request.Header.Set("Cookie", b.header())
	if form != nil {
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		request.Header.Set("Origin", appURL)
	}
	response, err := b.app.Test(request)
	if err != nil {
		b.t.Fatal(err)
	}
	b.mu.Lock()
	for _, line := range response.Header.Values("Set-Cookie") {
		pair, _, _ := strings.Cut(line, ";")
		name, value, _ := strings.Cut(pair, "=")
		if strings.Contains(line, "Max-Age=0") {
			delete(b.cookies, name)
		} else {
			b.cookies[name] = value
		}
	}
	b.mu.Unlock()
	text, _ := io.ReadAll(response.Body)
	return response, string(text)
}

func TestSignInOnFiber(t *testing.T) {
	issuer := fakeissuer.New(t)
	app, _ := newSignInApp(t, issuer, appURL)
	b := &fiberBrowser{t: t, app: app, cookies: map[string]string{}}
	if _, body := b.do("GET", "/", nil); body != "signed out" {
		t.Fatal(body)
	}
	response, _ := b.do("GET", "/dashboard?tab=1", nil)
	if response.StatusCode != http.StatusFound || response.Header.Get("Location") != "/auth/login?returnTo=%2Fdashboard%3Ftab%3D1" {
		t.Fatalf("a signed-out GET: %d %s", response.StatusCode, response.Header.Get("Location"))
	}
	if response, _ := b.do("POST", "/dashboard", url.Values{}); response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("a signed-out POST: %d", response.StatusCode)
	}
	login, _ := b.do("GET", "/auth/login?returnTo=%2Fdashboard%3Ftab%3D1", nil)
	callback, _ := b.do("GET", issuer.Authorize(login.Header.Get("Location")), nil)
	if callback.Header.Get("Location") != appURL+"/dashboard?tab=1" {
		t.Fatalf("the callback: %d %s", callback.StatusCode, callback.Header.Get("Location"))
	}
	if _, body := b.do("GET", "/dashboard", nil); body != "dashboard of user-1" {
		t.Fatal(body)
	}
	if response, _ := b.do("POST", "/auth/logout", url.Values{}); response.StatusCode != http.StatusSeeOther {
		t.Fatalf("logout: %d", response.StatusCode)
	}
	if _, body := b.do("GET", "/", nil); body != "signed out" {
		t.Fatal(body)
	}
	big, _ := b.do("POST", "/auth/logout", url.Values{"x": {strings.Repeat("a", nextidp.MaxSignInFormBytes)}})
	if big.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("a big form: %d", big.StatusCode)
	}
}

func TestFiberSharesOneRefreshAndTheHandlerSeesIt(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.ExpiresIn = 30 // inside the minute before expiry, so every read refreshes
	app, _ := newSignInApp(t, issuer, appURL)
	b := &fiberBrowser{t: t, app: app, cookies: map[string]string{}}
	login, _ := b.do("GET", "/auth/login", nil)
	b.do("GET", issuer.Authorize(login.Header.Get("Location")), nil)
	signedIn := b.header()

	issuer.TokenDelay = 100 * time.Millisecond
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			request := httptest.NewRequest("GET", "/", nil)
			request.Header.Set("Cookie", signedIn)
			response, err := app.Test(request)
			if err != nil {
				t.Error(err)
				return
			}
			body, _ := io.ReadAll(response.Body)
			fresh := response.Header.Values("Set-Cookie")
			if response.Header.Get("Cache-Control") != "private, no-store" || response.Header.Get("Vary") != "Cookie" {
				t.Errorf("a response with the session's cookies may be cached: %v", response.Header)
			}
			if !strings.HasPrefix(string(body), "hello user-1") || len(fresh) == 0 ||
				!strings.Contains(string(body), strings.Split(fresh[0], ";")[0]) {
				t.Errorf("%s %v", body, fresh)
			}
		})
	}
	wg.Wait()
	refreshes := 0
	for n := range issuer.Requests("/oauth2/token") {
		if issuer.TokenForm(n).Get("grant_type") == "refresh_token" {
			refreshes++
		}
	}
	if refreshes != 1 {
		t.Fatalf("%d refreshes for one refresh token", refreshes)
	}
}

func TestFiberKeepsARefreshPrivateWhenTheHandlerPanics(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.ExpiresIn = 30
	idp, err := nextidp.New(nextidp.Config{
		Issuer:       issuer.URL,
		ClientID:     fakeissuer.ClientID,
		ClientSecret: fakeissuer.ClientSecret,
		AppURL:       appURL,
		Secrets:      []string{testSecret},
	})
	if err != nil {
		t.Fatal(err)
	}
	app := fiber.New()
	app.Use(recover.New())
	app.Use(fiberidp.Middleware(idp))
	app.Get("/boom", func(c fiber.Ctx) error {
		c.Set(fiber.HeaderCacheControl, "public, max-age=3600")
		panic("a handler's bug")
	})
	b := &fiberBrowser{t: t, app: app, cookies: map[string]string{}}
	login, _ := b.do("GET", "/auth/login", nil)
	b.do("GET", issuer.Authorize(login.Header.Get("Location")), nil)
	response, _ := b.do("GET", "/boom", nil)
	if len(response.Header.Values("Set-Cookie")) == 0 || response.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatalf("%d %v", response.StatusCode, response.Header)
	}
}

func TestFiberSendsEveryCookieOfASplitSession(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.IDTokenClaims = map[string]any{"groups": strings.Repeat("g", 3000)}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	origin := "http://" + listener.Addr().String()
	app, _ := newSignInApp(t, issuer, origin, fiber.Config{ReadBufferSize: fiberidp.MinReadBufferSize})
	go func() { _ = app.Listener(listener, fiber.ListenConfig{DisableStartupMessage: true}) }()
	t.Cleanup(func() { _ = app.Shutdown() })

	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	get := func(target string) *http.Response {
		response, err := client.Get(target)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
		return response
	}
	login := get(origin + "/auth/login")
	callback := get(issuer.Authorize(login.Header.Get("Location")))
	var names []string
	for _, line := range callback.Header.Values("Set-Cookie") {
		name, _, _ := strings.Cut(line, "=")
		names = append(names, name)
	}
	if !strings.Contains(strings.Join(names, " "), "nextidp.session.0 nextidp.session.1") {
		t.Fatalf("Set-Cookie names: %v", names)
	}
	response, err := client.Get(origin + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if body, _ := io.ReadAll(response.Body); !strings.HasPrefix(string(body), "hello user-1") {
		t.Fatalf("%s", body)
	}
}

func TestBackChannelLogoutThroughFiber(t *testing.T) {
	issuer := fakeissuer.New(t)
	idp, err := nextidp.New(nextidp.Config{
		Issuer:       issuer.URL,
		ClientID:     fakeissuer.ClientID,
		ClientSecret: fakeissuer.ClientSecret,
		AppURL:       appURL,
		Secrets:      []string{testSecret},
		Store:        nextidp.NewMemoryStore(),
	})
	if err != nil {
		t.Fatal(err)
	}
	app := fiber.New()
	app.Use(fiberidp.Middleware(idp))
	form := url.Values{"logout_token": {issuer.LogoutToken(fakeissuer.ClientID, nil)}}
	request := httptest.NewRequest(http.MethodPost, "/auth/backchannel-logout", strings.NewReader(form.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := app.Test(request)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(response.Body)
		t.Fatalf("%d %s", response.StatusCode, body)
	}
}
