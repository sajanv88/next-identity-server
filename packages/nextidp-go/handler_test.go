package nextidp_test

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

func serve(handler http.Handler, method, target, authorization string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, target, nil)
	if authorization != "" {
		request.Header.Set("Authorization", authorization)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func whoAmI(w http.ResponseWriter, r *http.Request) {
	_, _ = w.Write([]byte(nextidp.TokenFrom(r.Context()).Subject))
}

func TestRequireTokenOnChiAndServeMux(t *testing.T) {
	issuer := fakeissuer.New(t)
	var logged bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logged, nil))
	api, _ := newAPI(t, issuer, func(c *nextidp.Config) {
		c.ResourceMetadata = &nextidp.ResourceMetadataConfig{Scopes: []string{"orders:read"}}
		c.Logger = logger
	})

	router := chi.NewRouter()
	router.With(api.RequireToken(nextidp.Scopes("orders:read"))).Get("/orders", whoAmI)
	router.Route("/admin", func(r chi.Router) {
		r.Use(api.RequireToken(nextidp.Scopes("orders:admin")))
		r.Get("/", whoAmI)
	})
	mux := http.NewServeMux()
	mux.Handle("/orders", api.RequireToken(nextidp.Scopes("orders:read"))(http.HandlerFunc(whoAmI)))

	token := "Bearer " + issuer.AccessToken(nil)
	for name, handler := range map[string]http.Handler{"chi": router, "ServeMux": mux} {
		if got := serve(handler, "GET", "/orders", token); got.Code != 200 || got.Body.String() != "user-1" {
			t.Errorf("%s: %d %q", name, got.Code, got.Body.String())
		}
		got := serve(handler, "GET", "/orders", "")
		if got.Code != 401 || !strings.HasPrefix(got.Header().Get("WWW-Authenticate"), `Bearer scope="orders:read", resource_metadata=`) ||
			got.Header().Get("Cache-Control") != "no-store" || !strings.Contains(got.Body.String(), `"error":"missing_token"`) {
			t.Errorf("%s without a token: %d %v %s", name, got.Code, got.Header(), got.Body.String())
		}
	}
	if got := serve(router, "GET", "/admin/", token); got.Code != 403 {
		t.Errorf("a missing scope: %d", got.Code)
	}

	issuer.Down.Store(true)
	fresh := "Bearer " + issuer.AccessToken(nil)
	other, _ := newAPI(t, issuer, func(c *nextidp.Config) { c.Logger = logger })
	got := serve(other.RequireToken()(http.HandlerFunc(whoAmI)), "GET", "/", fresh)
	if got.Code != 503 || !strings.Contains(got.Body.String(), "temporarily_unavailable") {
		t.Fatalf("%d %s", got.Code, got.Body.String())
	}
	if !strings.Contains(logged.String(), "code=discovery_failed") || strings.Contains(logged.String(), fresh[7:]) {
		t.Fatalf("logged %q", logged.String())
	}
}

func TestResourceMetadataAtAnEscapedPath(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer, func(c *nextidp.Config) {
		c.Audience = "https://mcp.example.test/my%20api"
		c.ResourceMetadata = &nextidp.ResourceMetadataConfig{}
	})
	if url := api.ResourceMetadataURL(); url != "https://mcp.example.test/.well-known/oauth-protected-resource/my%20api" {
		t.Fatal(url)
	}
	mux := http.NewServeMux()
	mux.Handle("/.well-known/oauth-protected-resource/", api.ResourceMetadata())
	if got := serve(mux, "GET", "/.well-known/oauth-protected-resource/my%20api", ""); got.Code != 200 {
		t.Fatalf("%d", got.Code)
	}
}

func TestResourceMetadataHandler(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, _ := newAPI(t, issuer, func(c *nextidp.Config) {
		c.Audience = "https://mcp.example.test/mcp"
		c.ResourceMetadata = &nextidp.ResourceMetadataConfig{Scopes: []string{"mcp:tools"}, Name: "Orders"}
	})
	router := chi.NewRouter()
	router.Handle("/.well-known/oauth-protected-resource/*", api.ResourceMetadata())

	got := serve(router, "GET", "/.well-known/oauth-protected-resource/mcp", "")
	want := `{"resource":"https://mcp.example.test/mcp","authorization_servers":["` + issuer.URL +
		`"],"bearer_methods_supported":["header"],"scopes_supported":["mcp:tools"],"resource_name":"Orders"}`
	if got.Code != 200 || got.Body.String() != want || got.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("%d %s", got.Code, got.Body.String())
	}
	if got := serve(router, "GET", "/.well-known/oauth-protected-resource/mcp/", ""); got.Code != 200 {
		t.Errorf("trailing slash: %d", got.Code)
	}
	if got := serve(router, "HEAD", "/.well-known/oauth-protected-resource/mcp", ""); got.Code != 200 || got.Body.Len() != 0 {
		t.Errorf("HEAD: %d", got.Code)
	}
	if got := serve(router, "OPTIONS", "/.well-known/oauth-protected-resource/mcp", ""); got.Code != 204 {
		t.Errorf("OPTIONS: %d", got.Code)
	}
	if got := serve(router, "POST", "/.well-known/oauth-protected-resource/mcp", ""); got.Code != 405 || got.Header().Get("Allow") == "" {
		t.Errorf("POST: %d", got.Code)
	}
	if got := serve(router, "GET", "/.well-known/oauth-protected-resource/other", ""); got.Code != 404 {
		t.Errorf("another path: %d", got.Code)
	}

	off, _ := newAPI(t, issuer)
	defer func() {
		if recover() == nil {
			t.Fatal("ResourceMetadata while off didn't panic")
		}
	}()
	off.ResourceMetadata()
}
