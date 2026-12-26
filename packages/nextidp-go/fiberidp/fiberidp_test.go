package fiberidp_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gofiber/fiber/v3"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/fiberidp"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
)

func newAPI(t *testing.T, issuer *fakeissuer.Issuer) *nextidp.Idp {
	t.Helper()
	api, err := nextidp.New(nextidp.Config{
		Issuer:           issuer.URL,
		Audience:         "https://api.example.test/mcp",
		ResourceMetadata: &nextidp.ResourceMetadataConfig{Scopes: []string{"orders:read"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return api
}

func call(t *testing.T, app *fiber.App, method, target, authorization string) (*http.Response, string) {
	t.Helper()
	request := httptest.NewRequest(method, target, nil)
	if authorization != "" {
		request.Header.Set("Authorization", authorization)
	}
	response, err := app.Test(request)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	return response, string(body)
}

func TestRequireToken(t *testing.T) {
	issuer := fakeissuer.New(t)
	api := newAPI(t, issuer)
	app := fiber.New() // Immutable off, as most apps run it
	app.Get("/orders", fiberidp.RequireToken(api, nextidp.Scopes("orders:read")), func(c fiber.Ctx) error {
		if nextidp.TokenFrom(c.Context()) != fiberidp.TokenFrom(c) {
			t.Error("the context and Locals hold different tokens")
		}
		return c.SendString(fiberidp.TokenFrom(c).Subject)
	})
	app.Get("/admin", fiberidp.RequireToken(api, nextidp.Scopes("orders:admin")), func(c fiber.Ctx) error {
		return c.SendString("admin")
	})

	token := issuer.AccessToken(map[string]any{"aud": "https://api.example.test/mcp"})
	if response, body := call(t, app, "GET", "/orders", "Bearer "+token); response.StatusCode != 200 || body != "user-1" {
		t.Fatalf("%d %q", response.StatusCode, body)
	}
	response, body := call(t, app, "GET", "/orders", "")
	if response.StatusCode != 401 || !strings.Contains(response.Header.Get("WWW-Authenticate"), "resource_metadata=") ||
		!strings.Contains(body, "missing_token") {
		t.Fatalf("%d %v %s", response.StatusCode, response.Header, body)
	}
	if response, _ := call(t, app, "GET", "/admin", "Bearer "+token); response.StatusCode != 403 {
		t.Fatalf("%d", response.StatusCode)
	}

	issuer.Down.Store(true)
	fresh := issuer.AccessToken(map[string]any{"aud": "https://api.example.test/mcp", "sub": "user-2"})
	if response, body := call(t, newAppDown(t, issuer), "GET", "/", "Bearer "+fresh); response.StatusCode != 503 ||
		!strings.Contains(body, "temporarily_unavailable") {
		t.Fatalf("%d %s", response.StatusCode, body)
	}
}

func newAppDown(t *testing.T, issuer *fakeissuer.Issuer) *fiber.App {
	app := fiber.New()
	app.Get("/", fiberidp.RequireToken(newAPI(t, issuer)), func(c fiber.Ctx) error { return c.SendString("through") })
	return app
}

// Fiber reuses its buffers once a handler returns; the token that's kept (introspection, the
// key set) must not change with the next request's data.
func TestKeptValuesOutliveTheRequest(t *testing.T) {
	issuer := fakeissuer.New(t)
	api := newAPI(t, issuer)
	app := fiber.New()
	app.Get("/", fiberidp.RequireToken(api), func(c fiber.Ctx) error { return c.SendString(fiberidp.TokenFrom(c).Subject) })

	var wg sync.WaitGroup
	for n := range 20 {
		wg.Go(func() {
			subject := []string{"ada", "grace"}[n%2]
			token := issuer.AccessToken(map[string]any{"aud": "https://api.example.test/mcp", "sub": subject})
			if response, body := call(t, app, "GET", "/", "Bearer "+token); response.StatusCode != 200 || body != subject {
				t.Errorf("%d %q, want %q", response.StatusCode, body, subject)
			}
		})
	}
	wg.Wait()
}

func TestResourceMetadataAtAnEscapedPath(t *testing.T) {
	issuer := fakeissuer.New(t)
	api, err := nextidp.New(nextidp.Config{
		Issuer:           issuer.URL,
		Audience:         "https://api.example.test/my%20api",
		ResourceMetadata: &nextidp.ResourceMetadataConfig{},
	})
	if err != nil {
		t.Fatal(err)
	}
	app := fiber.New()
	app.Use(fiberidp.ResourceMetadata(api))
	if response, body := call(t, app, "GET", "/.well-known/oauth-protected-resource/my%20api", ""); response.StatusCode != 200 {
		t.Fatalf("%d %s", response.StatusCode, body)
	}
}

func TestResourceMetadata(t *testing.T) {
	issuer := fakeissuer.New(t)
	api := newAPI(t, issuer)
	app := fiber.New()
	app.Use(fiberidp.ResourceMetadata(api))
	app.Get("/other", func(c fiber.Ctx) error { return c.SendString("other") })

	response, body := call(t, app, "GET", "/.well-known/oauth-protected-resource/mcp", "")
	if response.StatusCode != 200 || !strings.Contains(body, `"resource":"https://api.example.test/mcp"`) ||
		response.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("%d %s", response.StatusCode, body)
	}
	if response, _ := call(t, app, "OPTIONS", "/.well-known/oauth-protected-resource/mcp", ""); response.StatusCode != 204 {
		t.Fatalf("OPTIONS %d", response.StatusCode)
	}
	if response, body := call(t, app, "GET", "/other", ""); response.StatusCode != 200 || body != "other" {
		t.Fatalf("another path: %d %s", response.StatusCode, body)
	}
}
