package fiberidp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/fiberidp"
)

type vectorIssuer struct {
	issuer string
	jwks   []byte
}

func (v vectorIssuer) RoundTrip(r *http.Request) (*http.Response, error) {
	var body []byte
	switch r.URL.String() {
	case v.issuer + "/.well-known/openid-configuration":
		body, _ = json.Marshal(map[string]string{
			"issuer": v.issuer, "authorization_endpoint": v.issuer + "/authorize",
			"token_endpoint": v.issuer + "/token", "jwks_uri": v.issuer + "/jwks",
		})
	case v.issuer + "/jwks":
		body = v.jwks
	default:
		return &http.Response{StatusCode: 404, Body: io.NopCloser(bytes.NewReader(nil)), Request: r}, nil
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body)), Request: r}, nil
}

// The shared vectors through a Fiber route: 202 for one the server signed, RFC 8935's 400 for
// one it must refuse.
func TestWebhook(t *testing.T) {
	raw, err := os.ReadFile("../testdata/webhook_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Issuer   string          `json:"issuer"`
		ClientID string          `json:"clientId"`
		JWKS     json.RawMessage `json:"jwks"`
		Valid    []struct {
			Token string `json:"token"`
		} `json:"valid"`
		Invalid []struct {
			Token string `json:"token"`
			Err   string `json:"err"`
		} `json:"invalid"`
	}
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	idp, err := nextidp.New(nextidp.Config{
		Issuer:     vectors.Issuer,
		ClientID:   vectors.ClientID,
		AllowHTTP:  true,
		HTTPClient: &http.Client{Transport: vectorIssuer{issuer: vectors.Issuer, jwks: vectors.JWKS}},
	})
	if err != nil {
		t.Fatal(err)
	}
	var seen []string
	app := fiber.New()
	// The vectors were signed once, at a fixed time: a wide maxAge takes them now.
	app.Post("/identity-events", fiberidp.Webhook(idp, func(_ context.Context, event *nextidp.WebhookEvent) error {
		seen = append(seen, event.Type)
		return nil
	}, nextidp.WebhookMaxAge(100*365*24*time.Hour)))
	post := func(token string) (*http.Response, string) {
		request := httptest.NewRequest(http.MethodPost, "/identity-events", strings.NewReader(token))
		request.Header.Set("Content-Type", nextidp.SecurityEventContentType)
		response, err := app.Test(request)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(response.Body)
		return response, string(body)
	}

	if response, _ := post(vectors.Valid[0].Token); response.StatusCode != http.StatusAccepted {
		t.Fatalf("answered %d", response.StatusCode)
	}
	refusal := vectors.Invalid[0]
	response, body := post(refusal.Token)
	if response.StatusCode != http.StatusBadRequest || !strings.Contains(body, `"err":"`+refusal.Err+`"`) {
		t.Fatalf("answered %d %s", response.StatusCode, body)
	}
	if len(seen) != 1 || seen[0] != "user.created" {
		t.Fatalf("handled %v", seen)
	}
}
