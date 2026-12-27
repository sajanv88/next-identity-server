package nextidp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

func withStore(store nextidp.SessionStore) func(*nextidp.Config) {
	return func(c *nextidp.Config) { c.Store = store }
}

// on is the same browser, cookies and all, talking to another instance of the app.
func (b *browser) on(a *app) *browser {
	return &browser{t: b.t, app: a, names: b.names, cookies: b.cookies, origin: b.origin}
}

func sessionKeys(store *nextidp.MemoryStore) []string {
	var keys []string
	for _, key := range nextidp.MemoryKeys(store) {
		if strings.Contains(key, ":session:") {
			keys = append(keys, key)
		}
	}
	slices.Sort(keys)
	return keys
}

func backchannel(a *app, token string) nextidp.Response {
	return a.Handle(ctx, nextidp.Request{
		Method: http.MethodPost,
		Target: "/auth/backchannel-logout",
		Header: http.Header{"Content-Type": {"application/x-www-form-urlencoded"}},
		Body:   []byte(url.Values{"logout_token": {token}}.Encode()),
	})
}

func TestAStoreKeepsASealedReferenceInTheCookieAndNothingReadableInTheStore(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := nextidp.NewMemoryStore()
	b := newBrowser(t, newApp(t, issuer, withStore(store)))
	signIn(t, b, issuer, "/auth/login")
	s := sessionOf(t, b)
	if s == nil || len(b.cookies[session]) > 400 {
		t.Fatalf("session %v, cookie of %d", s, len(b.cookies[session]))
	}
	keys := sessionKeys(store)
	if len(keys) != 1 || !strings.HasPrefix(keys[0], "nextidp:"+fakeissuer.ClientID+":session:") {
		t.Fatalf("keys %v", keys)
	}
	record, _, _ := store.Get(ctx, keys[0])
	if strings.Contains(record, s.AccessToken) || strings.Contains(record, "user-1") {
		t.Fatal("the store holds something readable")
	}
}

func TestASignOutEndsEveryCopyOfAStoredSessionsCookie(t *testing.T) {
	issuer := fakeissuer.New(t)
	b := newBrowser(t, newApp(t, issuer, withStore(nextidp.NewMemoryStore())))
	signIn(t, b, issuer, "/auth/login")
	copied := b.header()
	b.post("/auth/logout", nil)
	if state, _ := b.app.ReadSession(ctx, copied); state.Session != nil {
		t.Fatal("a copy of the cookie outlived the sign-out")
	}
}

func TestANewSignInReplacesTheBrowsersStoredSession(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := nextidp.NewMemoryStore()
	b := newBrowser(t, newApp(t, issuer, withStore(store)))
	signIn(t, b, issuer, "/auth/login")
	signIn(t, b, issuer, "/auth/login")
	if keys := sessionKeys(store); len(keys) != 1 {
		t.Fatalf("keys %v", keys)
	}
}

func TestARefreshKeepsTheSameStoredSession(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := nextidp.NewMemoryStore()
	a := newApp(t, issuer, withStore(store))
	b := newBrowser(t, a)
	signIn(t, b, issuer, "/auth/login")
	keys := sessionKeys(store)
	before := sessionOf(t, b).AccessToken
	a.clock.Advance(250 * time.Second)
	state, err := a.ReadSession(ctx, b.header())
	if err != nil || state.Session == nil || state.Session.AccessToken == before {
		t.Fatalf("not refreshed: %v %+v", err, state)
	}
	if after := sessionKeys(store); !slices.Equal(after, keys) {
		t.Fatalf("keys %v, then %v", keys, after)
	}
}

// racingStore runs beforeNextRead once, just before the next read of a session: another
// instance acting between this one's read and its refresh.
type racingStore struct {
	*nextidp.MemoryStore
	mu             sync.Mutex
	beforeNextRead func()
}

func (s *racingStore) Get(ctx context.Context, key string) (string, bool, error) {
	value, found, err := s.MemoryStore.Get(ctx, key)
	s.mu.Lock()
	hook := s.beforeNextRead
	s.beforeNextRead = nil
	s.mu.Unlock()
	if hook != nil && strings.Contains(key, ":session:") {
		hook()
	}
	return value, found, err
}

func TestAnotherInstanceThatRefreshedFirstKeepsTheSessionSignedIn(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := &racingStore{MemoryStore: nextidp.NewMemoryStore()}
	first := newApp(t, issuer, withStore(store))
	second := newApp(t, issuer, withStore(store))
	b := newBrowser(t, first)
	signIn(t, b, issuer, "/auth/login")
	first.clock.Advance(250 * time.Second)
	second.clock.Advance(250 * time.Second)
	header := b.header()
	store.beforeNextRead = func() {
		if state, err := first.ReadSession(ctx, header); err != nil || state.Session == nil {
			t.Errorf("the first instance's refresh: %v", err)
		}
	}
	state, err := second.ReadSession(ctx, header)
	if err != nil || state.Session == nil {
		t.Fatalf("signed out by a refresh another instance made: %v", err)
	}
	if state, _ := second.ReadSession(ctx, header); state.Session == nil {
		t.Fatal("the session didn't stay")
	}
}

func TestASignedOutSessionIsntReadBackEvenIfItsRecordReappears(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := nextidp.NewMemoryStore()
	b := newBrowser(t, newApp(t, issuer, withStore(store)))
	signIn(t, b, issuer, "/auth/login")
	key := sessionKeys(store)[0]
	record, _, _ := store.Get(ctx, key)
	old := b.header()
	b.post("/auth/logout", nil)
	_ = store.Set(ctx, key, record, time.Hour)
	if state, _ := b.app.ReadSession(ctx, old); state.Session != nil {
		t.Fatal("a record written back after the sign-out signs in")
	}
}

// heldStore holds each session write while hold is open.
type heldStore struct {
	*nextidp.MemoryStore
	mu   sync.Mutex
	hold chan struct{}
}

func (s *heldStore) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	s.mu.Lock()
	hold := s.hold
	s.mu.Unlock()
	if hold != nil && strings.Contains(key, ":session:") {
		<-hold
	}
	return s.MemoryStore.Set(ctx, key, value, ttl)
}

func TestAWriteLandingJustAfterAnotherInstanceSignedOutIsntKept(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := &heldStore{MemoryStore: nextidp.NewMemoryStore()}
	first := newApp(t, issuer, withStore(store))
	second := newApp(t, issuer, withStore(store))
	b := newBrowser(t, first)
	signIn(t, b, issuer, "/auth/login")
	first.clock.Advance(250 * time.Second)
	hold := make(chan struct{})
	store.hold = hold
	read := make(chan nextidp.SessionState)
	header := b.header()
	go func() {
		state, _ := first.ReadSession(ctx, header)
		read <- state
	}()
	time.Sleep(100 * time.Millisecond)
	store.mu.Lock()
	store.hold = nil
	store.mu.Unlock()
	b.on(second).post("/auth/logout", nil)
	close(hold)
	if state := <-read; state.Session != nil {
		t.Fatal("the refresh handed back a session after the sign-out")
	}
	if state, _ := first.ReadSession(ctx, header); state.Session != nil {
		t.Fatal("the refresh's write outlived the sign-out")
	}
}

func TestARefreshLandingAfterAnotherInstanceSignedOutIsntKept(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := nextidp.NewMemoryStore()
	first := newApp(t, issuer, withStore(store))
	second := newApp(t, issuer, withStore(store))
	b := newBrowser(t, first)
	signIn(t, b, issuer, "/auth/login")
	first.clock.Advance(250 * time.Second)
	issuer.RefreshAnswerDelay = 300 * time.Millisecond
	read := make(chan nextidp.SessionState)
	header := b.header()
	go func() {
		state, _ := first.ReadSession(ctx, header)
		read <- state
	}()
	time.Sleep(100 * time.Millisecond)
	b.on(second).post("/auth/logout", nil)
	if state := <-read; state.Session != nil {
		t.Fatal("the refresh handed back a session after the sign-out")
	}
	if state, _ := first.ReadSession(ctx, header); state.Session != nil {
		t.Fatal("the refresh's write outlived the sign-out")
	}
}

type sealedVectors struct {
	Secret  string `json:"secret"`
	Vectors []struct {
		Purpose string `json:"purpose"`
		Sealed  string `json:"sealed"`
	} `json:"vectors"`
}

// The npm package's record and reference, sealed by jose: a Go app reads a session a Node app
// keeps in the same store.
func TestASessionTheNpmPackageStoredIsRead(t *testing.T) {
	raw, err := os.ReadFile("testdata/sealed_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors sealedVectors
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	sealed := map[string]string{}
	for _, v := range vectors.Vectors {
		sealed[v.Purpose] = v.Sealed
	}
	store := nextidp.NewMemoryStore()
	_ = store.Set(ctx, "nextidp:"+fakeissuer.ClientID+":session:abc", sealed["nextidp:stored-session"], time.Hour)
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, withStore(store), func(c *nextidp.Config) { c.Secrets = []string{vectors.Secret} })
	state, err := a.ReadSession(ctx, session+"="+sealed["nextidp:session-reference"])
	if err != nil || state.Session == nil || state.Session.User.ID != "user-1" {
		t.Fatalf("%v %+v", err, state)
	}
}

func TestBackChannelLogoutEndsTheSessionsFromThatAuthServerSessionAndNoOther(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, withStore(nextidp.NewMemoryStore()))
	ended, kept := newBrowser(t, a), newBrowser(t, a)
	issuer.IDTokenClaims = map[string]any{"sid": "s-1"}
	signIn(t, ended, issuer, "/auth/login")
	issuer.IDTokenClaims = map[string]any{"sid": "s-2"}
	signIn(t, kept, issuer, "/auth/login")
	response := backchannel(a, issuer.LogoutToken(fakeissuer.ClientID, map[string]any{"sid": "s-1"}))
	if response.Status != http.StatusOK || response.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("%d %s", response.Status, response.Body)
	}
	if sessionOf(t, ended) != nil {
		t.Fatal("the ended session is still signed in")
	}
	if sessionOf(t, kept) == nil {
		t.Fatal("another auth-server session's sign-in ended too")
	}
}

func TestBackChannelLogoutEndsASessionWhoseRefreshedIDTokenLeftOutItsSid(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, withStore(nextidp.NewMemoryStore()))
	b := newBrowser(t, a)
	issuer.IDTokenClaims = map[string]any{"sid": "s-1"}
	signIn(t, b, issuer, "/auth/login")
	issuer.RefreshIDTokenSub = "user-1"
	a.clock.Advance(250 * time.Second)
	if state, err := a.ReadSession(ctx, b.header()); err != nil || state.Session == nil {
		t.Fatalf("not refreshed: %v %+v", err, state)
	}
	now := a.clock.Now()
	token := issuer.LogoutToken(fakeissuer.ClientID, map[string]any{"sid": "s-1", "iat": now.Unix(), "exp": now.Add(2 * time.Minute).Unix()})
	if response := backchannel(a, token); response.Status != http.StatusOK {
		t.Fatalf("%d %s", response.Status, response.Body)
	}
	if sessionOf(t, b) != nil {
		t.Fatal("the ended session is still signed in")
	}
}

func TestBackChannelLogoutWithoutASidEndsEverySessionOfThePersonBegunBefore(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, withStore(nextidp.NewMemoryStore()))
	before, after := newBrowser(t, a), newBrowser(t, a)
	signIn(t, before, issuer, "/auth/login")
	a.clock.Advance(5 * time.Second)
	if response := backchannel(a, issuer.LogoutToken(fakeissuer.ClientID, map[string]any{"sid": nil})); response.Status != http.StatusOK {
		t.Fatalf("%d %s", response.Status, response.Body)
	}
	a.clock.Advance(5 * time.Second)
	signIn(t, after, issuer, "/auth/login")
	if sessionOf(t, before) != nil {
		t.Fatal("a session begun before the logout is still signed in")
	}
	if sessionOf(t, after) == nil {
		t.Fatal("a session begun after the logout ended")
	}
}

func TestBackChannelLogoutAcceptsALogoutTokenWithoutATyp(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, withStore(nextidp.NewMemoryStore()))
	b := newBrowser(t, a)
	issuer.IDTokenClaims = map[string]any{"sid": "s-1"}
	signIn(t, b, issuer, "/auth/login")
	token := issuer.LogoutTokenWith(issuer.KeyFor("rsa"), fakeissuer.ClientID, nil, "")
	if response := backchannel(a, token); response.Status != http.StatusOK || sessionOf(t, b) != nil {
		t.Fatalf("%d %s", response.Status, response.Body)
	}
}

func TestBackChannelLogoutRefusesAnythingButAValidLogoutToken(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, withStore(nextidp.NewMemoryStore()))
	b := newBrowser(t, a)
	issuer.IDTokenClaims = map[string]any{"sid": "s-1"}
	signIn(t, b, issuer, "/auth/login")
	logout := func(claims map[string]any) string { return issuer.LogoutToken(fakeissuer.ClientID, claims) }
	cases := map[string]string{
		"none":         "",
		"forged":       issuer.LogoutTokenWith(issuer.NewKey("rsa", "RS256"), fakeissuer.ClientID, nil, "logout+jwt"),
		"nonce":        logout(map[string]any{"nonce": "n"}),
		"another app":  logout(map[string]any{"aud": "another-client"}),
		"no event":     logout(map[string]any{"events": nil}),
		"other events": logout(map[string]any{"events": map[string]any{"http://example.test/other": map[string]any{}}}),
		"nobody":       logout(map[string]any{"sid": nil, "sub": nil}),
		"expired":      logout(map[string]any{"exp": time.Now().Add(-2 * time.Minute).Unix()}),
		"no iat":       logout(map[string]any{"iat": nil}),
		"iat ahead":    logout(map[string]any{"iat": time.Now().Add(5 * time.Minute).Unix()}),
		"another iss":  logout(map[string]any{"iss": "https://elsewhere.example.test"}),
		"typ JWT":      issuer.LogoutTokenWith(issuer.KeyFor("rsa"), fakeissuer.ClientID, nil, "JWT"),
		"an ID token":  issuer.IDToken(fakeissuer.ClientID, map[string]any{"sid": "s-1"}),
		"not a JWT":    "x",
	}
	for name, token := range cases {
		response := backchannel(a, token)
		if response.Status != http.StatusBadRequest || string(response.Body) != `{"error":"invalid_request"}` {
			t.Errorf("%s: %d %s", name, response.Status, response.Body)
		}
	}
	if sessionOf(t, b) == nil {
		t.Fatal("a refused logout token ended the session")
	}
	if !slices.Contains(a.codes(), nextidp.CodeInvalidLogoutToken) {
		t.Fatalf("reported %v", a.codes())
	}
}

func TestBackChannelLogoutIsAPostAndOnlyThereWithAStore(t *testing.T) {
	issuer := fakeissuer.New(t)
	stored := newApp(t, issuer, withStore(nextidp.NewMemoryStore()))
	if response := newBrowser(t, stored).get("/auth/backchannel-logout"); response.Status != http.StatusMethodNotAllowed {
		t.Fatalf("GET: %d", response.Status)
	}
	if response := backchannel(newApp(t, issuer), "x"); response.Status != http.StatusNotFound {
		t.Fatalf("without a store: %d", response.Status)
	}
}

func TestAppsSharingAStoreStayApart(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := nextidp.NewMemoryStore()
	mine := newApp(t, issuer, withStore(store))
	theirs := newApp(t, issuer, withStore(store), func(c *nextidp.Config) { c.ClientID = "other client/1" })
	b := newBrowser(t, mine)
	issuer.IDTokenClaims = map[string]any{"sid": "s-1"}
	signIn(t, b, issuer, "/auth/login")
	if state, _ := theirs.ReadSession(ctx, b.header()); state.Session != nil {
		t.Fatal("another app read this app's session")
	}
	if response := backchannel(theirs, issuer.LogoutToken("other client/1", nil)); response.Status != http.StatusOK {
		t.Fatalf("%d %s", response.Status, response.Body)
	}
	if !slices.Contains(nextidp.MemoryKeys(store), "nextidp:other%20client%2F1:ended-sid:s-1") {
		t.Fatalf("keys %v", nextidp.MemoryKeys(store))
	}
	if sessionOf(t, b) == nil {
		t.Fatal("another app's logout ended this app's session")
	}
}

func TestBackChannelLogoutThroughNetHTTP(t *testing.T) {
	issuer := fakeissuer.New(t)
	a := newApp(t, issuer, withStore(nextidp.NewMemoryStore()))
	server := httptest.NewServer(a.Routes())
	t.Cleanup(server.Close)
	response, err := http.PostForm(server.URL+"/auth/backchannel-logout",
		url.Values{"logout_token": {issuer.LogoutToken(fakeissuer.ClientID, nil)}})
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("%d", response.StatusCode)
	}
}

// failingStore fails every call once broken is set.
type failingStore struct {
	*nextidp.MemoryStore
	broken bool
}

var errStoreDown = errors.New("store down")

func (s *failingStore) Get(ctx context.Context, key string) (string, bool, error) {
	if s.broken {
		return "", false, errStoreDown
	}
	return s.MemoryStore.Get(ctx, key)
}

func (s *failingStore) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	if s.broken {
		return errStoreDown
	}
	return s.MemoryStore.Set(ctx, key, value, ttl)
}

func TestAStoreThatFailsIsNeverASignedOutSession(t *testing.T) {
	issuer := fakeissuer.New(t)
	store := &failingStore{MemoryStore: nextidp.NewMemoryStore()}
	a := newApp(t, issuer, withStore(store))
	b := newBrowser(t, a)
	issuer.IDTokenClaims = map[string]any{"sid": "s-1"}
	signIn(t, b, issuer, "/auth/login")
	store.broken = true
	_, err := a.ReadSession(ctx, b.header())
	var e *nextidp.Error
	if !errors.As(err, &e) || e.Code != nextidp.CodeSessionStoreFailed || !errors.Is(err, errStoreDown) {
		t.Fatalf("read: %v", err)
	}
	server := httptest.NewServer(a.Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {})))
	t.Cleanup(server.Close)
	request, _ := http.NewRequest(http.MethodGet, server.URL+"/", nil)
	request.Header.Set("Cookie", b.header())
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("middleware: %d", response.StatusCode)
	}
	if response := b.post("/auth/logout", nil); response.Status != http.StatusInternalServerError {
		t.Fatalf("logout: %d", response.Status)
	}
	if response := backchannel(a, issuer.LogoutToken(fakeissuer.ClientID, nil)); response.Status != http.StatusInternalServerError {
		t.Fatalf("back-channel logout: %d", response.Status)
	}
}

func TestAMemoryStoreForgetsWhatExpired(t *testing.T) {
	store := nextidp.NewMemoryStore()
	c := newClock()
	nextidp.SetMemoryClock(store, c.Now)
	_ = store.Set(ctx, "k", "v", time.Minute)
	if value, found, _ := store.Get(ctx, "k"); !found || value != "v" {
		t.Fatal("not kept")
	}
	c.Advance(time.Minute)
	if _, found, _ := store.Get(ctx, "k"); found {
		t.Fatal("kept past its time")
	}
}

func TestAStoreNeedsSignIn(t *testing.T) {
	_, err := nextidp.New(nextidp.Config{Issuer: "https://auth.example.test", Store: nextidp.NewMemoryStore()})
	if err == nil || !strings.Contains(err.Error(), "Store") {
		t.Fatalf("%v", err)
	}
}
