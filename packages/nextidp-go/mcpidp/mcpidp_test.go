package mcpidp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/mcpidp"
)

const mcpURL = "https://mcp.example.test/mcp"

type bearer struct {
	token string
	base  http.RoundTripper
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.base.RoundTrip(r)
}

type whoAmIOut struct {
	Subject  string `json:"subject"`
	Exchange string `json:"exchange"`
}

// A real MCP server on chi, behind nextidp, and a real MCP client calling a tool that
// exchanges the person's token for one to another API.
func TestAnMCPServerOnChi(t *testing.T) {
	issuer := fakeissuer.New(t)
	idp, err := nextidp.New(nextidp.Config{
		Issuer: issuer.URL, Audience: mcpURL,
		ClientID: fakeissuer.ClientID, ClientSecret: fakeissuer.ClientSecret,
		ResourceMetadata: &nextidp.ResourceMetadataConfig{Scopes: []string{"mcp:tools"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "orders", Version: "1"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "whoami"}, func(ctx context.Context, req *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, whoAmIOut, error) {
		token := mcpidp.TokenOf(req.Extra.TokenInfo)
		if token == nil {
			return nil, whoAmIOut{}, errors.New("no token")
		}
		exchanged, err := idp.ExchangeToken(ctx, token.Raw, nextidp.Resource("https://orders.example.test"))
		return nil, whoAmIOut{Subject: token.Subject, Exchange: exchanged}, err
	})
	router := chi.NewRouter()
	router.Handle("/mcp", mcpidp.RequireBearerToken(idp, nextidp.Scopes("mcp:tools"))(
		mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)))
	router.Handle("/.well-known/oauth-protected-resource/*", idp.ResourceMetadata())
	site := httptest.NewServer(router)
	t.Cleanup(site.Close)

	token := issuer.AccessToken(map[string]any{"aud": mcpURL, "scope": "mcp:tools"})
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint:   site.URL + "/mcp",
		HTTPClient: &http.Client{Transport: bearer{token: token, base: http.DefaultTransport}},
		MaxRetries: -1,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "whoami"})
	if err != nil || result.IsError {
		t.Fatalf("%v %+v", err, result)
	}
	out, _ := result.StructuredContent.(map[string]any)
	if out["subject"] != "user-1" || out["exchange"] != "exchanged-1" {
		t.Fatalf("%+v", result.StructuredContent)
	}
	if form := issuer.TokenForm(0); form.Get("subject_token") != token {
		t.Fatalf("exchanged %v", form)
	}

	// No token: nextidp's challenge, naming the scopes and the metadata for the client.
	response, err := http.Post(site.URL+"/mcp", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	challenge := response.Header.Get("WWW-Authenticate")
	if response.StatusCode != 401 || !strings.Contains(challenge, `scope="mcp:tools"`) ||
		!strings.Contains(challenge, `resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"`) {
		t.Fatalf("%d %q", response.StatusCode, challenge)
	}
}

func TestTokenVerifierForTheSDKsOwnMiddleware(t *testing.T) {
	issuer := fakeissuer.New(t)
	idp, _ := nextidp.New(nextidp.Config{Issuer: issuer.URL, Audience: mcpURL})
	verifier := mcpidp.TokenVerifier(idp)

	info, err := verifier(context.Background(), issuer.AccessToken(map[string]any{"aud": mcpURL}), nil)
	if err != nil || info.UserID != "user-1" || info.Expiration.IsZero() || mcpidp.TokenOf(info).Subject != "user-1" {
		t.Fatalf("%v %+v", err, info)
	}
	_, err = verifier(context.Background(), issuer.AccessToken(nil), nil)
	if !errors.Is(err, auth.ErrInvalidToken) || !nextidp.IsTokenError(err) {
		t.Fatalf("a token for another API: %v", err)
	}
	issuer.Down.Store(true)
	fresh, _ := nextidp.New(nextidp.Config{Issuer: issuer.URL, Audience: mcpURL})
	_, err = mcpidp.TokenVerifier(fresh)(context.Background(), issuer.AccessToken(map[string]any{"aud": mcpURL}), nil)
	if err == nil || errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("a token that can't be checked: %v", err)
	}
}

func TestMetadata(t *testing.T) {
	issuer := fakeissuer.New(t)
	idp, _ := nextidp.New(nextidp.Config{Issuer: issuer.URL, Audience: mcpURL, ResourceMetadata: &nextidp.ResourceMetadataConfig{Name: "Orders"}})
	metadata, err := mcpidp.Metadata(idp)
	if err != nil || metadata.Resource != mcpURL || metadata.AuthorizationServers[0] != issuer.URL || metadata.ResourceName != "Orders" {
		t.Fatalf("%v %+v", err, metadata)
	}
}
