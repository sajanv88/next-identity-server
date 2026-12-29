package nextidp_test

import (
	"strings"
	"testing"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

func TestNewNamesEveryProblem(t *testing.T) {
	_, err := nextidp.New(nextidp.Config{
		Issuer:           "http://auth.example.com",
		ClientSecret:     "a secret",
		Audience:         "not a uri",
		ResourceMetadata: &nextidp.ResourceMetadataConfig{},
	})
	e := asError(t, err)
	if e.Code != nextidp.CodeMisconfigured {
		t.Fatalf("code %s", e.Code)
	}
	for _, want := range []string{"Issuer (IDP_ISSUER) must be https", "needs ClientID", "Audience (IDP_AUDIENCE) must be an absolute URI", "ResourceMetadata needs Audience"} {
		if !strings.Contains(e.Message, want) {
			t.Errorf("%q doesn't say %q", e.Message, want)
		}
	}
	if strings.Contains(e.Message, "a secret") {
		t.Error("the message repeats a value")
	}
}

func TestIssuerRules(t *testing.T) {
	cases := []struct {
		issuer    string
		allowHTTP bool
		ok        bool
	}{
		{"https://auth.example.com", false, true},
		{"https://auth.example.com/", false, true},
		{"http://localhost:3000", false, true},
		{"http://127.0.0.1:3000", false, true},
		{"http://[::1]:3000", false, true},
		{"http://auth.localhost", false, true},
		{"http://auth.localtest.me:3000", false, false},
		{"http://auth.localtest.me:3000", true, true},
		{"https://auth.example.com?x=1", false, false},
		{"https://user:pass@auth.example.com", false, false},
		{"ftp://auth.example.com", false, false},
		{"", false, false},
	}
	for _, c := range cases {
		_, err := nextidp.New(nextidp.Config{Issuer: c.issuer, AllowHTTP: c.allowHTTP})
		if (err == nil) != c.ok {
			t.Errorf("%q (AllowHTTP %v): got %v", c.issuer, c.allowHTTP, err)
		}
	}
}

func TestConfigFromEnv(t *testing.T) {
	t.Setenv("IDP_ISSUER", " https://auth.example.com ")
	t.Setenv("IDP_AUDIENCE", "https://mcp.example.com/mcp")
	t.Setenv("IDP_RESOURCE_METADATA", "true")
	t.Setenv("IDP_ALLOW_HTTP", "false")
	config := nextidp.ConfigFromEnv()
	if config.Issuer != "https://auth.example.com" || config.ResourceMetadata == nil || config.AllowHTTP {
		t.Fatalf("%+v", config)
	}
	idp, err := nextidp.New(config)
	if err != nil {
		t.Fatal(err)
	}
	if got := idp.ResourceMetadataURL(); got != "https://mcp.example.com/.well-known/oauth-protected-resource/mcp" {
		t.Fatalf("metadata URL %q", got)
	}
}

func TestMetadataDropsDefaultPortAndOfflineAccess(t *testing.T) {
	idp, err := nextidp.New(nextidp.Config{
		Issuer:   "https://auth.example.com:443/",
		Audience: "https://mcp.example.com:443/mcp/",
		ResourceMetadata: &nextidp.ResourceMetadataConfig{
			Scopes: []string{"mcp:tools", "offline_access", " mcp:tools "},
			Name:   " Orders ",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := idp.ResourceMetadataURL(); got != "https://mcp.example.com/.well-known/oauth-protected-resource/mcp" {
		t.Fatalf("metadata URL %q", got)
	}
	document, _ := idp.ResourceMetadataDocument()
	if document.AuthorizationServers[0] != "https://auth.example.com" || len(document.ScopesSupported) != 1 ||
		document.ResourceName != "Orders" || document.Resource != "https://mcp.example.com:443/mcp/" {
		t.Fatalf("%+v", document)
	}
}
