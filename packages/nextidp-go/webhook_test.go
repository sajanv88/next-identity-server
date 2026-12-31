package nextidp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

type webhookVector struct {
	Name    string         `json:"name"`
	Token   string         `json:"token"`
	Type    string         `json:"type"`
	URI     string         `json:"uri"`
	JTI     string         `json:"jti"`
	Payload map[string]any `json:"payload"`
	Err     string         `json:"err"`
}

type webhookVectors struct {
	Issuer   string          `json:"issuer"`
	ClientID string          `json:"clientId"`
	Now      int64           `json:"now"`
	JWKS     json.RawMessage `json:"jwks"`
	Valid    []webhookVector `json:"valid"`
	Invalid  []webhookVector `json:"invalid"`
}

func loadWebhookVectors(t *testing.T) webhookVectors {
	t.Helper()
	raw, err := os.ReadFile("testdata/webhook_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors webhookVectors
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	return vectors
}

// keysDownTransport is the vectors' issuer, whose keys can't be fetched.
type keysDownTransport struct{ issuerTransport }

func (t keysDownTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if strings.HasSuffix(r.URL.Path, "/jwks") {
		return nil, errors.New("connection refused")
	}
	return t.issuerTransport.RoundTrip(r)
}

func webhookIdp(t *testing.T, vectors webhookVectors, transport http.RoundTripper) (*nextidp.Idp, *time.Time) {
	t.Helper()
	if transport == nil {
		transport = issuerTransport{issuer: vectors.Issuer, jwks: vectors.JWKS}
	}
	idp, err := nextidp.New(nextidp.Config{
		Issuer:     vectors.Issuer,
		ClientID:   vectors.ClientID,
		AllowHTTP:  true,
		HTTPClient: &http.Client{Transport: transport},
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(vectors.Now, 0)
	nextidp.SetClock(idp, func() time.Time { return now })
	return idp, &now
}

func webhookErrorOf(t *testing.T, err error) *nextidp.Error {
	t.Helper()
	var e *nextidp.Error
	if !errors.As(err, &e) {
		t.Fatalf("not a *nextidp.Error: %v", err)
	}
	return e
}

// The tokens Next-Identity Server signed are taken, and every one made to be refused gets its
// RFC 8935 code, as in the npm, Python and .NET packages.
func TestWebhookVectors(t *testing.T) {
	vectors := loadWebhookVectors(t)
	idp, _ := webhookIdp(t, vectors, nil)
	for _, vector := range vectors.Valid {
		t.Run(vector.Name, func(t *testing.T) {
			event, err := idp.VerifyWebhook(context.Background(), nextidp.SecurityEventContentType, []byte(vector.Token))
			if err != nil {
				t.Fatal(err)
			}
			if event.Type != vector.Type || event.URI != vector.URI || event.JTI != vector.JTI || event.Txn != "" {
				t.Fatalf("got %s %s %s %q", event.Type, event.URI, event.JTI, event.Txn)
			}
			if !reflect.DeepEqual(event.Payload, vector.Payload) {
				t.Fatalf("payload %v, want %v", event.Payload, vector.Payload)
			}
		})
	}
	for _, vector := range vectors.Invalid {
		t.Run(vector.Name, func(t *testing.T) {
			_, err := idp.VerifyWebhook(context.Background(), nextidp.SecurityEventContentType, []byte(vector.Token))
			e := webhookErrorOf(t, err)
			if e.Code != nextidp.CodeInvalidWebhook || string(e.WebhookError) != vector.Err {
				t.Fatalf("got %s %s, want %s", e.Code, e.WebhookError, vector.Err)
			}
		})
	}
}

func TestWebhookContentTypeAndAge(t *testing.T) {
	vectors := loadWebhookVectors(t)
	idp, now := webhookIdp(t, vectors, nil)
	token := []byte(vectors.Valid[0].Token)
	_, err := idp.VerifyWebhook(context.Background(), "application/jwt", token)
	if e := webhookErrorOf(t, err); e.WebhookError != nextidp.WebhookInvalidRequest {
		t.Fatalf("got %s", e.WebhookError)
	}
	*now = now.Add(10 * time.Minute)
	_, err = idp.VerifyWebhook(context.Background(), nextidp.SecurityEventContentType, token)
	if e := webhookErrorOf(t, err); e.WebhookError != nextidp.WebhookInvalidRequest {
		t.Fatalf("got %s", e.WebhookError)
	}
	if _, err := idp.VerifyWebhook(context.Background(), nextidp.SecurityEventContentType, token, nextidp.WebhookMaxAge(time.Hour)); err != nil {
		t.Fatal(err)
	}
}

func TestWebhookWithoutKeysOrClientID(t *testing.T) {
	vectors := loadWebhookVectors(t)
	idp, _ := webhookIdp(t, vectors, keysDownTransport{issuerTransport{issuer: vectors.Issuer, jwks: vectors.JWKS}})
	_, err := idp.VerifyWebhook(context.Background(), nextidp.SecurityEventContentType, []byte(vectors.Valid[0].Token))
	if e := webhookErrorOf(t, err); e.Code != nextidp.CodeDiscoveryFailed {
		t.Fatalf("got %s", e.Code)
	}
	if got := nextidp.WebhookRefusal(err).Status; got != http.StatusServiceUnavailable {
		t.Fatalf("answered %d", got)
	}

	noClient, err := nextidp.New(nextidp.Config{Issuer: vectors.Issuer, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := noClient.CheckWebhooks(); err == nil || !strings.Contains(err.Error(), "ClientID (IDP_CLIENT_ID)") {
		t.Fatalf("got %v", err)
	}
}

// The net/http handler on chi: 202 once the handler has it, RFC 8935's 400 for a refusal or a
// body past the limit, 500 when the handler fails, and 405 to anything but a POST.
func TestWebhookHandlerOnChi(t *testing.T) {
	vectors := loadWebhookVectors(t)
	idp, _ := webhookIdp(t, vectors, nil)
	var seen []string
	fail := false
	router := chi.NewRouter()
	router.Handle("/identity-events", idp.Webhook(func(_ context.Context, event *nextidp.WebhookEvent) error {
		if fail {
			return errors.New("the database is down")
		}
		seen = append(seen, event.Type)
		return nil
	}))
	post := func(body string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, "/identity-events", strings.NewReader(body))
		request.Header.Set("Content-Type", nextidp.SecurityEventContentType)
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, request)
		return recorder
	}

	if got := post(vectors.Valid[0].Token).Code; got != http.StatusAccepted {
		t.Fatalf("answered %d", got)
	}
	refused := post(vectors.Invalid[0].Token)
	var answer struct {
		Err string `json:"err"`
	}
	if refused.Code != http.StatusBadRequest || json.Unmarshal(refused.Body.Bytes(), &answer) != nil || answer.Err != vectors.Invalid[0].Err {
		t.Fatalf("answered %d %s", refused.Code, refused.Body.String())
	}
	if got := post(strings.Repeat("a", nextidp.MaxWebhookBytes+1)).Code; got != http.StatusBadRequest {
		t.Fatalf("a body past the limit answered %d", got)
	}
	fail = true
	if got := post(vectors.Valid[0].Token).Code; got != http.StatusInternalServerError {
		t.Fatalf("a failing handler answered %d", got)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/identity-events", nil))
	if recorder.Code != http.StatusMethodNotAllowed || recorder.Header().Get("Allow") != http.MethodPost {
		t.Fatalf("a GET answered %d", recorder.Code)
	}
	if !reflect.DeepEqual(seen, []string{"user.created"}) {
		t.Fatalf("handled %v", seen)
	}
}
