package nextidp_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

func TestServiceTokensAreKeptPerScopesAndResource(t *testing.T) {
	issuer := fakeissuer.New(t)
	svc, clock := newService(t, issuer, func(c *nextidp.Config) { c.Resource = fakeissuer.API })

	first, err := svc.ServiceToken(ctx, nextidp.Scopes("orders:write", "orders:read"))
	if err != nil {
		t.Fatal(err)
	}
	form := issuer.TokenForm(0)
	if form.Get("grant_type") != "client_credentials" || form.Get("scope") != "orders:read orders:write" ||
		form.Get("resource") != fakeissuer.API || form.Get("client_id") != "" {
		t.Fatalf("%v", form)
	}
	same, _ := svc.ServiceToken(ctx, nextidp.Scopes("orders:read", "orders:write", "orders:read"))
	other, _ := svc.ServiceToken(ctx, nextidp.Scopes("orders:read"), nextidp.Resource("https://other.example.test"))
	if same != first || other == first {
		t.Fatalf("%s %s %s", first, same, other)
	}

	clock.Advance(240*time.Second + time.Second)
	renewed, _ := svc.ServiceToken(ctx, nextidp.Scopes("orders:read", "orders:write"))
	if renewed == first {
		t.Fatal("kept past a minute before it expires")
	}
	fresh, _ := svc.ServiceToken(ctx, nextidp.Scopes("orders:read", "orders:write"), nextidp.Fresh())
	if fresh == renewed {
		t.Fatal("Fresh kept the token")
	}
	svc.DropServiceToken(fresh)
	if again, _ := svc.ServiceToken(ctx, nextidp.Scopes("orders:read", "orders:write")); again == fresh {
		t.Fatal("a dropped token was kept")
	}
}

func TestCallsAtOnceShareOneRequest(t *testing.T) {
	issuer := fakeissuer.New(t)
	svc, _ := newService(t, issuer)
	var wg sync.WaitGroup
	tokens := make([]string, 20)
	for n := range tokens {
		wg.Go(func() { tokens[n], _ = svc.ServiceToken(ctx, nextidp.Scopes("orders:read")) })
	}
	wg.Wait()
	for _, token := range tokens {
		if token != tokens[0] || token == "" {
			t.Fatalf("%v", tokens)
		}
	}
	if got := issuer.Requests("/oauth2/token"); got != 1 {
		t.Fatalf("%d requests", got)
	}
}

func TestARefusalIsntKept(t *testing.T) {
	issuer := fakeissuer.New(t)
	svc, _ := newService(t, issuer)
	issuer.TokenRefusal = "invalid_scope"
	_, err := svc.ServiceToken(ctx, nextidp.Scopes("nope"))
	e := asError(t, err)
	if e.Code != nextidp.CodeServiceTokenFailed || e.Status != 400 || e.Message != "The token endpoint refused: invalid_scope." {
		t.Fatalf("%+v", e)
	}
	issuer.TokenRefusal = ""
	if _, err := svc.ServiceToken(ctx, nextidp.Scopes("nope")); err != nil {
		t.Fatal(err)
	}
}

func TestATokenWithoutALifetimeIsntKept(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.ExpiresIn = 0
	svc, _ := newService(t, issuer)
	first, _ := svc.ServiceToken(ctx)
	second, _ := svc.ServiceToken(ctx)
	if first == second {
		t.Fatal("kept a token with no lifetime")
	}
}

func TestServiceTokensNeedAConfidentialClient(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer)
	if _, err := api.ServiceToken(ctx); codeOf(err) != nextidp.CodeMisconfigured {
		t.Fatal(err)
	}
	svc, _ := newService(t, issuer)
	if _, err := svc.ServiceToken(ctx, nextidp.Scopes("a b")); codeOf(err) != nextidp.CodeMisconfigured {
		t.Fatal(err)
	}
	if _, err := svc.ServiceToken(ctx, nextidp.Resource("not a uri")); codeOf(err) != nextidp.CodeMisconfigured {
		t.Fatal(err)
	}
}

func TestExchangeToken(t *testing.T) {
	issuer := fakeissuer.New(t)
	svc, clock := newService(t, issuer)
	subject := issuer.AccessToken(map[string]any{"exp": time.Now().Add(2 * time.Minute).Unix()})

	if _, err := svc.ExchangeToken(ctx, subject); codeOf(err) != nextidp.CodeMisconfigured {
		t.Fatalf("without a resource: %v", err)
	}
	first, err := svc.ExchangeToken(ctx, subject, nextidp.Resource("https://orders.example.test"), nextidp.Scopes("orders:read"))
	if err != nil {
		t.Fatal(err)
	}
	form := issuer.TokenForm(0)
	if form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:token-exchange" || form.Get("subject_token") != subject ||
		form.Get("subject_token_type") != "urn:ietf:params:oauth:token-type:access_token" ||
		form.Get("requested_token_type") != "urn:ietf:params:oauth:token-type:access_token" ||
		form.Get("resource") != "https://orders.example.test" || form.Get("scope") != "orders:read" {
		t.Fatalf("%v", form)
	}
	if again, _ := svc.ExchangeToken(ctx, subject, nextidp.Resource("https://orders.example.test"), nextidp.Scopes("orders:read")); again != first {
		t.Fatal("not kept")
	}
	// The subject expires in two minutes, so the exchanged one is renewed a minute before.
	clock.Advance(61 * time.Second)
	if later, _ := svc.ExchangeToken(ctx, subject, nextidp.Resource("https://orders.example.test"), nextidp.Scopes("orders:read")); later == first {
		t.Fatal("kept past the token it came from")
	}

	issuer.TokenRefusal = "invalid_target"
	_, err = svc.ExchangeToken(ctx, subject, nextidp.Resource("https://elsewhere.test"))
	if e := asError(t, err); e.Code != nextidp.CodeTokenExchangeFailed || strings.Contains(e.Message, "secret detail") {
		t.Fatalf("%+v", e)
	}
}

func TestServiceTransport(t *testing.T) {
	issuer := fakeissuer.New(t)
	svc, _ := newService(t, issuer)
	var mu sync.Mutex
	var seen []string
	refuseNext := false
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		defer mu.Unlock()
		seen = append(seen, r.Header.Get("Authorization")+" "+string(body))
		if refuseNext {
			refuseNext = false
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	t.Cleanup(api.Close)
	elsewhere := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("the token went to another origin")
		}
	}))
	t.Cleanup(elsewhere.Close)

	if _, err := svc.ServiceTransport(nil); codeOf(err) != nextidp.CodeMisconfigured {
		t.Fatalf("no origins: %v", err)
	}
	transport, err := svc.ServiceTransport(nil, nextidp.Resource(api.URL+"/v1"), nextidp.Scopes("orders:read"))
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Transport: transport}

	request, _ := http.NewRequest(http.MethodPost, api.URL+"/orders", strings.NewReader("first"))
	request.Header.Set("authorization", "Bearer someone-elses")
	response, err := client.Do(request)
	if err != nil || response.StatusCode != 200 {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if request.Header.Get("authorization") != "Bearer someone-elses" {
		t.Fatal("the caller's request was changed")
	}

	mu.Lock()
	refuseNext = true
	mu.Unlock()
	response, err = client.Post(api.URL+"/orders", "text/plain", strings.NewReader("again"))
	if err != nil || response.StatusCode != 200 {
		t.Fatalf("not sent again after a 401: %v %v", err, response.StatusCode)
	}
	_ = response.Body.Close()

	if response, err := client.Get(elsewhere.URL); err == nil {
		_ = response.Body.Close()
	}

	mu.Lock()
	defer mu.Unlock()
	if len(seen) != 3 || seen[0] != "Bearer service-1 first" || seen[1] != "Bearer service-1 again" || seen[2] != "Bearer service-2 again" {
		t.Fatalf("%q", seen)
	}
}

func TestServiceTransportDoesntResendABodyItCantReplay(t *testing.T) {
	issuer := fakeissuer.New(t)
	svc, _ := newService(t, issuer)
	var sent []string
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent = append(sent, r.Header.Get("Authorization"))
		w.WriteHeader(http.StatusUnauthorized)
	}))
	t.Cleanup(api.Close)
	transport, _ := svc.ServiceTransport(nil, nextidp.Origins(api.URL))
	client := &http.Client{Transport: transport}
	request, _ := http.NewRequest(http.MethodPost, api.URL, io.NopCloser(strings.NewReader("once")))
	request.GetBody = nil
	response, err := client.Do(request)
	if err != nil || response.StatusCode != 401 || len(sent) != 1 {
		t.Fatalf("%v %q", err, sent)
	}
	_ = response.Body.Close()

	// The refused token was dropped all the same: the next request gets a new one.
	response, err = client.Get(api.URL)
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if len(sent) < 2 || sent[1] == sent[0] {
		t.Fatalf("the refused token was sent again: %q", sent)
	}
}
