package nextidp_test

import (
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

const (
	appURL     = "https://app.example.test"
	testSecret = "a test secret that is at least thirty-two characters long"
	session    = "__Host-nextidp.session"
	flowCookie = "__Host-nextidp.flow"
	signedOut  = "__Secure-nextidp.signed-out"
)

// app is an Idp signing people in to appURL, with what it reported.
type app struct {
	*nextidp.Idp
	clock *clock

	mu       sync.Mutex
	reported []*nextidp.Error
}

func newApp(t *testing.T, issuer *fakeissuer.Issuer, change ...func(*nextidp.Config)) *app {
	t.Helper()
	a := &app{}
	config := nextidp.Config{
		Issuer:       issuer.URL,
		ClientID:     fakeissuer.ClientID,
		ClientSecret: fakeissuer.ClientSecret,
		AppURL:       appURL,
		Secrets:      []string{testSecret},
		OnError: func(e *nextidp.Error) {
			a.mu.Lock()
			defer a.mu.Unlock()
			a.reported = append(a.reported, e)
		},
	}
	for _, c := range change {
		c(&config)
	}
	idp, err := nextidp.New(config)
	if err != nil {
		t.Fatal(err)
	}
	a.Idp, a.clock = idp, newClock()
	nextidp.SetClock(idp, a.clock.Now)
	return a
}

func (a *app) codes() []nextidp.ErrorCode {
	a.mu.Lock()
	defer a.mu.Unlock()
	var codes []nextidp.ErrorCode
	for _, e := range a.reported {
		codes = append(codes, e.Code)
	}
	return codes
}

// browser keeps cookies across responses, as a browser does, and sends them back.
type browser struct {
	t       *testing.T
	app     *app
	names   []string
	cookies map[string]string
	origin  string
}

func newBrowser(t *testing.T, a *app) *browser {
	return &browser{t: t, app: a, cookies: map[string]string{}, origin: appURL}
}

func (b *browser) header() string {
	var pairs []string
	for _, name := range b.names {
		pairs = append(pairs, name+"="+b.cookies[name])
	}
	return strings.Join(pairs, "; ")
}

func (b *browser) take(r nextidp.Response) nextidp.Response {
	for _, line := range r.Header.Values("Set-Cookie") {
		pair, _, _ := strings.Cut(line, ";")
		name, value, _ := strings.Cut(pair, "=")
		if strings.Contains(line, "Max-Age=0") {
			if _, held := b.cookies[name]; held {
				delete(b.cookies, name)
				var kept []string
				for _, each := range b.names {
					if each != name {
						kept = append(kept, each)
					}
				}
				b.names = kept
			}
			continue
		}
		if _, held := b.cookies[name]; !held {
			b.names = append(b.names, name)
		}
		b.cookies[name] = value
	}
	return r
}

func (b *browser) has(name string) bool {
	_, held := b.cookies[name]
	return held
}

func (b *browser) get(target string) nextidp.Response {
	b.t.Helper()
	return b.take(b.app.Handle(ctx, nextidp.Request{
		Method: http.MethodGet,
		Target: strings.TrimPrefix(target, appURL),
		Header: http.Header{"Cookie": {b.header()}},
	}))
}

func (b *browser) post(target string, form url.Values) nextidp.Response {
	b.t.Helper()
	header := http.Header{"Cookie": {b.header()}, "Content-Type": {"application/x-www-form-urlencoded"}}
	if b.origin != "" {
		header.Set("Origin", b.origin)
	}
	return b.take(b.app.Handle(ctx, nextidp.Request{
		Method: http.MethodPost,
		Target: strings.TrimPrefix(target, appURL),
		Header: header,
		Body:   []byte(form.Encode()),
	}))
}

func location(t *testing.T, r nextidp.Response) string {
	t.Helper()
	if r.Status < 300 || r.Status > 399 {
		t.Fatalf("not a redirect: %d %s", r.Status, r.Body)
	}
	return r.Header.Get("Location")
}

func queryOf(t *testing.T, target string) url.Values {
	t.Helper()
	u, err := url.Parse(target)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}

// signIn goes from loginTarget through the auth server and back, and returns the callback's
// answer.
func signIn(t *testing.T, b *browser, issuer *fakeissuer.Issuer, loginTarget string, change ...func(*fakeissuer.Grant)) nextidp.Response {
	t.Helper()
	authorize := location(t, b.get(loginTarget))
	return b.get(issuer.Authorize(authorize, change...))
}

func sessionOf(t *testing.T, b *browser) *nextidp.Session {
	t.Helper()
	state, err := b.app.ReadSession(ctx, b.header())
	if err != nil {
		t.Fatal(err)
	}
	return state.Session
}
