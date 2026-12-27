package nextidp_test

import (
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

// webApp is an app on a real server, signing in through issuer, with a client that keeps
// cookies and follows no redirects.
type webApp struct {
	t      *testing.T
	issuer *fakeissuer.Issuer
	app    *app
	server *httptest.Server
	client *http.Client
}

func newWebApp(t *testing.T, router func(a *app) http.Handler) *webApp {
	t.Helper()
	issuer := fakeissuer.New(t)
	w := &webApp{t: t, issuer: issuer}
	var handler http.Handler
	w.server = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) { handler.ServeHTTP(rw, r) }))
	t.Cleanup(w.server.Close)
	w.app = newApp(t, issuer, func(c *nextidp.Config) { c.AppURL = w.server.URL })
	handler = router(w.app)
	jar, _ := cookiejar.New(nil)
	w.client = &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return w
}

func (w *webApp) do(method, path string, form url.Values) (*http.Response, string) {
	w.t.Helper()
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	request, _ := http.NewRequest(method, w.server.URL+path, body)
	if form != nil {
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		request.Header.Set("Origin", w.server.URL)
	}
	response, err := w.client.Do(request)
	if err != nil {
		w.t.Fatal(err)
	}
	defer response.Body.Close()
	text, _ := io.ReadAll(response.Body)
	return response, string(text)
}

func (w *webApp) signIn(path string) *http.Response {
	w.t.Helper()
	login, _ := w.do(http.MethodGet, path, nil)
	back := w.issuer.Authorize(login.Header.Get("Location"))
	callback, _ := w.do(http.MethodGet, strings.TrimPrefix(back, w.server.URL), nil)
	return callback
}

func pages(a *app, mux interface {
	Handle(string, http.Handler)
}) {
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "public, max-age=3600")
		if s := nextidp.SessionFrom(r.Context()); s != nil {
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "hello "+s.User.ID+" cookie:"+r.Header.Get("Cookie"))
			return
		}
		_, _ = io.WriteString(w, "signed out")
	}))
}

func routers() map[string]func(a *app) http.Handler {
	return map[string]func(a *app) http.Handler{
		"chi": func(a *app) http.Handler {
			r := chi.NewRouter()
			r.Use(a.Middleware)
			r.Mount("/auth", a.Routes())
			r.With(a.RequireSession).Get("/dashboard", func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.WriteString(w, "dashboard of "+nextidp.SessionFrom(r.Context()).User.ID)
			})
			r.With(a.RequireSession).Post("/dashboard", func(w http.ResponseWriter, r *http.Request) {})
			r.Get("/", func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Cache-Control", "public, max-age=3600")
				if s := nextidp.SessionFrom(r.Context()); s != nil {
					w.WriteHeader(http.StatusOK)
					_, _ = io.WriteString(w, "hello "+s.User.ID+" cookie:"+r.Header.Get("Cookie"))
					return
				}
				_, _ = io.WriteString(w, "signed out")
			})
			return r
		},
		"ServeMux": func(a *app) http.Handler {
			mux := http.NewServeMux()
			mux.Handle("/auth/", a.Routes())
			mux.Handle("/dashboard", a.RequireSession(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					_, _ = io.WriteString(w, "dashboard of "+nextidp.SessionFrom(r.Context()).User.ID)
				}
			})))
			pages(a, mux)
			return a.Middleware(mux)
		},
	}
}

func TestSignInOnNetHTTP(t *testing.T) {
	for name, router := range routers() {
		t.Run(name, func(t *testing.T) {
			w := newWebApp(t, router)
			if _, body := w.do(http.MethodGet, "/", nil); body != "signed out" {
				t.Fatal(body)
			}
			response, _ := w.do(http.MethodGet, "/dashboard?tab=1", nil)
			if response.StatusCode != http.StatusFound || response.Header.Get("Location") != "/auth/login?returnTo=%2Fdashboard%3Ftab%3D1" {
				t.Fatalf("a signed-out GET: %d %s", response.StatusCode, response.Header.Get("Location"))
			}
			if response, _ := w.do(http.MethodPost, "/dashboard", url.Values{}); response.StatusCode != http.StatusUnauthorized {
				t.Fatalf("a signed-out POST: %d", response.StatusCode)
			}
			callback := w.signIn("/auth/login?returnTo=%2Fdashboard%3Ftab%3D1")
			if callback.Header.Get("Location") != w.server.URL+"/dashboard?tab=1" {
				t.Fatalf("the callback: %s", callback.Header.Get("Location"))
			}
			if _, body := w.do(http.MethodGet, "/dashboard?tab=1", nil); body != "dashboard of user-1" {
				t.Fatal(body)
			}

			// A minute before the access token expires, the middleware refreshes it: the browser
			// gets the new cookie, and the handler already sees it.
			w.app.clock.Advance(250 * time.Second)
			before := w.client.Jar.Cookies(mustURL(t, w.server.URL))
			response, body := w.do(http.MethodGet, "/", nil)
			if !strings.HasPrefix(body, "hello user-1") || len(response.Header.Values("Set-Cookie")) == 0 {
				t.Fatalf("%s %v", body, response.Header.Values("Set-Cookie"))
			}
			if response.Header.Get("Cache-Control") != "private, no-store" || response.Header.Get("Vary") != "Cookie" {
				t.Fatalf("a response with the session's cookies may be cached: %v", response.Header)
			}
			if plain, _ := w.do(http.MethodGet, "/", nil); plain.Header.Get("Cache-Control") != "public, max-age=3600" {
				t.Fatalf("a page without new cookies lost its own policy: %v", plain.Header)
			}
			after := w.client.Jar.Cookies(mustURL(t, w.server.URL))
			if !strings.Contains(body, "nextidp.session="+valueOf(after, "nextidp.session")) || valueOf(after, "nextidp.session") == valueOf(before, "nextidp.session") {
				t.Fatal("the handler didn't see the refreshed cookie")
			}

			logout, _ := w.do(http.MethodPost, "/auth/logout", url.Values{})
			if logout.StatusCode != http.StatusSeeOther {
				t.Fatalf("logout: %d", logout.StatusCode)
			}
			if _, body := w.do(http.MethodGet, "/", nil); body != "signed out" {
				t.Fatal(body)
			}
		})
	}
}

func TestAHandlerThatWritesNothingStillSendsARefreshPrivate(t *testing.T) {
	w := newWebApp(t, func(a *app) http.Handler {
		mux := http.NewServeMux()
		mux.Handle("/auth/", a.Routes())
		mux.HandleFunc("/silent", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "public, max-age=3600")
		})
		return a.Middleware(mux)
	})
	w.signIn("/auth/login")
	w.app.clock.Advance(250 * time.Second)
	response, _ := w.do(http.MethodGet, "/silent", nil)
	if len(response.Header.Values("Set-Cookie")) == 0 || response.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatalf("%v", response.Header)
	}
}

func TestAHandlerThatPanicsStillSendsARefreshPrivate(t *testing.T) {
	w := newWebApp(t, func(a *app) http.Handler {
		mux := http.NewServeMux()
		mux.Handle("/auth/", a.Routes())
		mux.HandleFunc("/boom", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "public, max-age=3600")
			panic("a handler's bug")
		})
		inner := a.Middleware(mux)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if recover() != nil {
					w.WriteHeader(http.StatusInternalServerError)
				}
			}()
			inner.ServeHTTP(w, r)
		})
	})
	w.signIn("/auth/login")
	w.app.clock.Advance(250 * time.Second)
	response, _ := w.do(http.MethodGet, "/boom", nil)
	if response.StatusCode != http.StatusInternalServerError || response.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatalf("%d %v", response.StatusCode, response.Header)
	}
}

func TestRoutesRefuseABigForm(t *testing.T) {
	w := newWebApp(t, func(a *app) http.Handler { return a.Routes() })
	response, _ := w.do(http.MethodPost, "/auth/logout", url.Values{"x": {strings.Repeat("a", nextidp.MaxSignInFormBytes)}})
	if response.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("%d", response.StatusCode)
	}
}

func mustURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func valueOf(cookies []*http.Cookie, name string) string {
	for _, c := range cookies {
		if c.Name == name {
			return c.Value
		}
	}
	return ""
}
