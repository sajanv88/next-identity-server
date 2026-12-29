package nextidp_test

import (
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

func TestAcceptsEachAlgorithm(t *testing.T) {
	issuer := fakeissuer.New(t)
	issuer.Rotate(
		issuer.KeyFor("rsa"), issuer.KeyFor("ec"), issuer.KeyFor("ed"),
		issuer.NewKey("ps", "PS256"), issuer.NewKey("legacy-ed", "EdDSA"),
	)
	api, _ := newAPI(t, issuer)
	for _, kid := range []string{"rsa", "ps", "ec", "ed", "legacy-ed"} {
		token, err := api.VerifyAccessToken(ctx, issuer.AccessTokenWith(issuer.KeyFor(kid), nil))
		if err != nil {
			t.Errorf("%s: %v", kid, err)
			continue
		}
		if token.Subject != "user-1" || token.ClientID != "app-1" || !token.HasScope("orders:read") || token.IsService {
			t.Errorf("%s: %+v", kid, token)
		}
	}
}

func TestRefusesTokensThatArentForThisAPI(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer)
	rsa := issuer.KeyFor("rsa")
	other := issuer.NewKey("rsa", "RS256")
	now := time.Now()
	cases := map[string]string{
		"an ID token":              issuer.Sign(rsa, map[string]any{"iss": issuer.URL, "aud": fakeissuer.API, "exp": now.Add(time.Minute).Unix()}, nil),
		"another issuer":           issuer.AccessToken(map[string]any{"iss": "https://elsewhere.test"}),
		"another API":              issuer.AccessToken(map[string]any{"aud": "https://other.example.test"}),
		"this API inside one aud":  issuer.AccessToken(map[string]any{"aud": fakeissuer.API + " https://other.example.test"}),
		"expired past the skew":    issuer.AccessToken(map[string]any{"exp": now.Add(-61 * time.Second).Unix()}),
		"no expiry":                issuer.AccessToken(map[string]any{"exp": nil}),
		"not valid yet":            issuer.AccessToken(map[string]any{"nbf": now.Add(2 * time.Minute).Unix()}),
		"a key the issuer doesn't": issuer.AccessTokenWith(other, nil),
		"unsigned":                 unsigned(issuer.AccessToken(nil)),
		"garbage":                  "a.b.c",
	}
	for name, token := range cases {
		_, err := api.VerifyAccessToken(ctx, token)
		if codeOf(err) != nextidp.CodeInvalidToken || !nextidp.IsTokenError(err) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

// unsigned swaps a token's header for {"alg":"none"} and drops the signature.
func unsigned(token string) string {
	parts := strings.Split(token, ".")
	return "eyJhbGciOiJub25lIiwidHlwIjoiYXQrand0In0." + parts[1] + "."
}

func TestAcceptsWithinTheClockSkew(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer)
	now := time.Now()
	for name, claims := range map[string]map[string]any{
		"expired 30 s ago":    {"exp": now.Add(-30 * time.Second).Unix()},
		"valid in 30 seconds": {"nbf": now.Add(30 * time.Second).Unix()},
		"scope as a list":     {"scope": []string{"orders:read"}},
		"aud as a list":       {"aud": []string{"https://other.test", fakeissuer.API}},
	} {
		if _, err := api.VerifyAccessToken(ctx, issuer.AccessToken(claims)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestScopesAndTheChallenge(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer, func(c *nextidp.Config) {
		c.Audience = "https://api.example.test"
		c.ResourceMetadata = &nextidp.ResourceMetadataConfig{}
	})
	_, err := api.VerifyAccessToken(ctx, issuer.AccessToken(nil), nextidp.Scopes("orders:read", "orders:write"))
	e := asError(t, err)
	if e.Code != nextidp.CodeInsufficientScope || e.Status != 403 {
		t.Fatalf("%+v", e)
	}
	refusal := nextidp.TokenRefusal(err)
	want := `Bearer error="insufficient_scope", error_description="The access token lacks: orders:write.", scope="orders:read orders:write", resource_metadata="https://api.example.test/.well-known/oauth-protected-resource"`
	if refusal.Status != 403 || refusal.Header.Get("WWW-Authenticate") != want {
		t.Fatalf("%d %q", refusal.Status, refusal.Header.Get("WWW-Authenticate"))
	}

	_, err = api.VerifyBearer(ctx, "", nextidp.Scopes("orders:read"))
	refusal = nextidp.TokenRefusal(err)
	if codeOf(err) != nextidp.CodeMissingToken || refusal.Status != 401 ||
		refusal.Header.Get("WWW-Authenticate") != `Bearer scope="orders:read", resource_metadata="https://api.example.test/.well-known/oauth-protected-resource"` {
		t.Fatalf("%v %q", err, refusal.Header.Get("WWW-Authenticate"))
	}
}

func TestBearerToken(t *testing.T) {
	for header, want := range map[string]string{
		"Bearer abc.def-_~+/=": "abc.def-_~+/=",
		"bearer   abc":         "abc",
		"Bearer abc ":          "abc",
		"Basic abc":            "",
		"Bearer":               "",
		"Bearer a b":           "",
		"Bearer a\"b":          "",
	} {
		got, _ := nextidp.BearerToken(header)
		if got != want {
			t.Errorf("%q: got %q", header, got)
		}
	}
}

func TestKeysAreKeptAndRefetchedForANewKeyAtMostOnceAMinute(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, clock := newAPI(t, issuer)
	if _, err := api.VerifyAccessToken(ctx, issuer.AccessToken(nil)); err != nil {
		t.Fatal(err)
	}
	if _, err := api.VerifyAccessToken(ctx, issuer.AccessToken(nil)); err != nil {
		t.Fatal(err)
	}
	if got := issuer.Requests("/jwks"); got != 1 {
		t.Fatalf("keys fetched %d times", got)
	}

	clock.Advance(2 * time.Minute)
	rotated := issuer.NewKey("rsa-2", "RS256")
	issuer.Rotate(rotated)
	if _, err := api.VerifyAccessToken(ctx, issuer.AccessTokenWith(rotated, nil)); err != nil {
		t.Fatalf("a rotated key: %v", err)
	}
	if got := issuer.Requests("/jwks"); got != 2 {
		t.Fatalf("keys fetched %d times", got)
	}

	for n := range 3 {
		made := issuer.NewKey(fmt.Sprintf("made-up-%d", n), "RS256")
		if _, err := api.VerifyAccessToken(ctx, issuer.AccessTokenWith(made, nil)); codeOf(err) != nextidp.CodeInvalidToken {
			t.Fatal(err)
		}
	}
	if got := issuer.Requests("/jwks"); got != 2 {
		t.Fatalf("made-up key IDs fetched the keys %d times", got)
	}
}

func TestAFailedRefetchKeepsTheKeys(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, clock := newAPI(t, issuer)
	known := issuer.AccessToken(nil)
	if _, err := api.VerifyAccessToken(ctx, known); err != nil {
		t.Fatal(err)
	}
	clock.Advance(2 * time.Minute)
	issuer.Down.Store(true)
	unknown := issuer.AccessTokenWith(issuer.NewKey("made-up", "RS256"), nil)
	if _, err := api.VerifyAccessToken(ctx, unknown); codeOf(err) != nextidp.CodeDiscoveryFailed {
		t.Fatalf("an unknown key while the keys can't be fetched: %v", err)
	}
	if _, err := api.VerifyAccessToken(ctx, known); err != nil {
		t.Fatalf("the kept keys were dropped: %v", err)
	}
}

// hangingTransport answers nothing until the request is cancelled.
type hangingTransport struct{}

func (hangingTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	<-r.Context().Done()
	return nil, r.Context().Err()
}

func TestEachRequestIsTimedOutWhateverTheClient(t *testing.T) {
	api, err := nextidp.New(nextidp.Config{
		Issuer:     "https://auth.example.test",
		Audience:   fakeissuer.API,
		HTTPClient: &http.Client{Transport: hangingTransport{}},
	})
	if err != nil {
		t.Fatal(err)
	}
	nextidp.SetRequestTimeout(api, 50*time.Millisecond)
	for range 2 {
		started := time.Now()
		if _, err := api.VerifyAccessToken(ctx, "a.b.c"); codeOf(err) != nextidp.CodeDiscoveryFailed {
			t.Fatalf("got %v", err)
		}
		if took := time.Since(started); took > 5*time.Second {
			t.Fatalf("took %v", took)
		}
	}
}

func TestATokenThatCantBeCheckedIsNeverAPass(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer)
	token := issuer.AccessToken(nil)
	issuer.Down.Store(true)
	_, err := api.VerifyAccessToken(ctx, token)
	if codeOf(err) != nextidp.CodeDiscoveryFailed || nextidp.IsTokenError(err) {
		t.Fatalf("got %v", err)
	}
	if got := nextidp.TokenRefusal(err); got.Status != 503 || got.Header.Get("Retry-After") != "5" {
		t.Fatalf("%+v", got)
	}

	issuer.Down.Store(false)
	if _, err := api.VerifyAccessToken(ctx, token); err != nil {
		t.Fatalf("a failure was kept: %v", err)
	}
}

func TestIntrospection(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, clock := newService(t, issuer, func(c *nextidp.Config) { c.ClientID = fakeissuer.ClientID })
	exp := float64(time.Now().Add(10 * time.Minute).Unix())
	issuer.Introspected["opaque-1"] = map[string]any{
		"active": true, "sub": "user-1", "client_id": "app-1", "scope": "orders:read",
		"aud": fakeissuer.API, "iss": issuer.URL, "exp": exp,
		"org": map[string]any{"id": "org-1"}, "groups": []any{"finance"},
	}
	issuer.Introspected["for-another-api"] = map[string]any{"active": true, "aud": "https://other.test", "client_id": fakeissuer.ClientID}
	issuer.Introspected["from-elsewhere"] = map[string]any{"active": true, "aud": fakeissuer.API, "iss": "https://elsewhere.test"}
	issuer.Introspected["inside-one-aud"] = map[string]any{"active": true, "aud": fakeissuer.API + " https://other.test"}
	issuer.Introspected["in-a-list"] = map[string]any{"active": true, "aud": []any{"https://other.test", fakeissuer.API}}

	token, err := api.VerifyAccessToken(ctx, "opaque-1", nextidp.Scopes("orders:read"))
	if err != nil || token.Subject != "user-1" || token.Raw != "opaque-1" {
		t.Fatalf("%v %+v", err, token)
	}
	token.Claims["sub"] = "changed"
	token.Claims["org"].(map[string]any)["id"] = "changed"
	token.Claims["groups"].([]any)[0] = "changed"
	again, _ := api.VerifyAccessToken(ctx, "opaque-1")
	if again.Subject != "user-1" || again.Claims["sub"] != "user-1" ||
		again.Claims["org"].(map[string]any)["id"] != "org-1" || again.Claims["groups"].([]any)[0] != "finance" {
		t.Fatal("changing a result changed the kept one")
	}
	if got := issuer.Requests("/oauth2/introspect"); got != 1 {
		t.Fatalf("introspected %d times", got)
	}
	clock.Advance(61 * time.Second)
	if _, err := api.VerifyAccessToken(ctx, "opaque-1"); err != nil {
		t.Fatal(err)
	}
	if got := issuer.Requests("/oauth2/introspect"); got != 2 {
		t.Fatalf("kept past a minute: %d", got)
	}

	if _, err := api.VerifyAccessToken(ctx, "in-a-list"); err != nil {
		t.Errorf("one of a list of audiences: %v", err)
	}
	for _, refused := range []string{"inactive", "for-another-api", "from-elsewhere", "inside-one-aud"} {
		if _, err := api.VerifyAccessToken(ctx, refused); codeOf(err) != nextidp.CodeInvalidToken {
			t.Errorf("%s: %v", refused, err)
		}
	}

	own, _ := newService(t, issuer, func(c *nextidp.Config) { c.AcceptOwnTokens = true })
	if _, err := own.VerifyAccessToken(ctx, "for-another-api"); err != nil {
		t.Errorf("AcceptOwnTokens: %v", err)
	}
}

func TestIntrospectionNeedsCredentials(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer)
	_, err := api.VerifyAccessToken(ctx, "opaque")
	if codeOf(err) != nextidp.CodeInvalidToken || !strings.Contains(err.Error(), "ClientSecret") {
		t.Fatal(err)
	}
}

func TestAnAPIWithoutAudience(t *testing.T) {
	issuer := fakeissuer.New(t)
	idp, err := nextidp.New(nextidp.Config{Issuer: issuer.URL})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := idp.VerifyAccessToken(ctx, issuer.AccessToken(nil)); codeOf(err) != nextidp.CodeMisconfigured {
		t.Fatal(err)
	}
	defer func() {
		if recover() == nil {
			t.Fatal("RequireToken without Audience didn't panic")
		}
	}()
	idp.RequireToken()
}

func TestTheTokenStaysOutOfLogsAndPrints(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer)
	raw := issuer.AccessToken(nil)
	token, err := api.VerifyAccessToken(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	var logged strings.Builder
	slog.New(slog.NewJSONHandler(&logged, nil)).Info("checked", "token", token)
	for _, out := range []string{fmt.Sprint(token), fmt.Sprintf("%+v", token), fmt.Sprintf("%#v", token), logged.String()} {
		if strings.Contains(out, raw) {
			t.Errorf("the token is in %q", out)
		}
	}
}

func TestDiscoveryMustNameThisIssuer(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, err := nextidp.New(nextidp.Config{Issuer: strings.Replace(issuer.URL, "127.0.0.1", "localhost", 1), Audience: fakeissuer.API})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := api.VerifyAccessToken(ctx, issuer.AccessToken(nil)); codeOf(err) != nextidp.CodeDiscoveryFailed {
		t.Fatal(err)
	}
}
