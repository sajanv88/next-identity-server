package nextidp_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"testing"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

type joseVectors struct {
	Issuer   string            `json:"issuer"`
	Audience string            `json:"audience"`
	JWKS     json.RawMessage   `json:"jwks"`
	Tokens   map[string]string `json:"tokens"`
}

// issuerTransport answers for an issuer that isn't running: its discovery document and keys.
type issuerTransport struct {
	issuer string
	jwks   []byte
}

func (t issuerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	var body []byte
	switch r.URL.String() {
	case t.issuer + "/.well-known/openid-configuration":
		body, _ = json.Marshal(map[string]string{
			"issuer": t.issuer, "authorization_endpoint": t.issuer + "/authorize",
			"token_endpoint": t.issuer + "/token", "jwks_uri": t.issuer + "/jwks",
		})
	case t.issuer + "/jwks":
		body = t.jwks
	default:
		return &http.Response{StatusCode: 404, Body: io.NopCloser(bytes.NewReader(nil)), Request: r}, nil
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body)), Request: r}, nil
}

// Tokens signed by jose, the npm package's library, so the Go checks are proven against
// signatures they didn't make themselves: Ed25519 above all, under both of its names.
func TestTokensSignedByJose(t *testing.T) {
	raw, err := os.ReadFile("testdata/jose_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors joseVectors
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	api, err := nextidp.New(nextidp.Config{
		Issuer:     vectors.Issuer,
		Audience:   vectors.Audience,
		HTTPClient: &http.Client{Transport: issuerTransport{issuer: vectors.Issuer, jwks: vectors.JWKS}},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, alg := range []string{"RS256", "PS256", "ES256", "Ed25519", "EdDSA"} {
		token, err := api.VerifyAccessToken(ctx, vectors.Tokens[alg], nextidp.Scopes("orders:read"))
		if err != nil || token.Subject != "user-1" {
			t.Errorf("%s: %v", alg, err)
		}
	}
}
