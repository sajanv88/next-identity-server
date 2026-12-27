// Package fakeissuer is an auth server for nextidp's tests: discovery, keys, the token
// endpoint and introspection, on an httptest.Server. It's a Go port of the npm package's
// test/fake-issuer.ts.
package fakeissuer

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lestrrat-go/jwx/v3/jwa"
	"github.com/lestrrat-go/jwx/v3/jwk"
	"github.com/lestrrat-go/jwx/v3/jws"
)

const (
	// API is the API the tests check tokens for.
	API = "https://api.example.test"
	// ClientID and ClientSecret are a confidential client the token endpoint knows. The
	// secret holds characters Basic authentication must encode.
	ClientID     = "service-client"
	ClientSecret = "s3cret:with/odd+chars"
)

// Key is one of the issuer's signing keys.
type Key struct {
	Kid     string
	Alg     string
	private any
}

// Issuer is a running fake auth server.
type Issuer struct {
	t      testing.TB
	server *httptest.Server
	URL    string

	mu      sync.Mutex
	keys    []Key
	retired []Key
	// Down answers every request with 503.
	Down atomic.Bool
	// TokenRefusal, when set, is the OAuth error the token endpoint answers with.
	TokenRefusal string
	// ExpiresIn is what the token endpoint says its tokens last; 0 leaves it out.
	ExpiresIn int
	// Introspected is what introspection answers for each token; an unknown one is inactive.
	Introspected map[string]map[string]any
	// Requests counts requests by path.
	requests map[string]int
	// TokenForms are the token endpoint's requests, in order.
	TokenForms []url.Values
	// TokenDelay holds every token endpoint answer this long.
	TokenDelay time.Duration
	// RevocationStatus, when set, is what the revocation endpoint answers.
	RevocationStatus int
	// RefreshAnswerDelay holds a refresh grant's answer this long after its tokens are issued.
	RefreshAnswerDelay time.Duration
	// IDTokenClaims are added to every ID token a code grant issues.
	IDTokenClaims map[string]any
	// RefreshIDTokenSub, when set, makes the refresh grant return an ID token for that sub.
	RefreshIDTokenSub string
	// IDTokenTyp, when set, is the typ header of the ID tokens it issues.
	IDTokenTyp string
	// ForgeIDTokens signs ID tokens with a key the issuer doesn't publish.
	ForgeIDTokens atomic.Bool
	// PARRefusal, when set, is the OAuth error the PAR endpoint answers with.
	PARRefusal string
	// PARForms are the PAR endpoint's requests, in order.
	PARForms []url.Values
	// UserinfoAnswer and UserinfoStatus are what userinfo answers; by default user-1's email.
	UserinfoAnswer map[string]any
	UserinfoStatus int
	// Management is the management API, under ManagementPath.
	Management *Management
	issued     atomic.Int64
	signIn     *signInState
	hidden     map[string]bool
}

// New starts a fake issuer with an RSA, an EC P-256 and an Ed25519 key, and stops it when the
// test ends.
func New(t testing.TB) *Issuer {
	t.Helper()
	issuer := &Issuer{
		t:            t,
		ExpiresIn:    300,
		Introspected: map[string]map[string]any{},
		requests:     map[string]int{},
	}
	issuer.Management = &Management{issuer: issuer, answers: map[string][]answer{}, refused: map[string]bool{}}
	issuer.keys = []Key{issuer.NewKey("rsa", "RS256"), issuer.NewKey("ec", "ES256"), issuer.NewKey("ed", "Ed25519")}
	issuer.server = httptest.NewServer(http.HandlerFunc(issuer.serve))
	issuer.URL = issuer.server.URL
	t.Cleanup(issuer.server.Close)
	return issuer
}

// NewKey makes a key for alg (RS256 and PS256 share RSA keys) without adding it to the set.
func (i *Issuer) NewKey(kid, alg string) Key {
	i.t.Helper()
	var private any
	var err error
	switch alg {
	case "RS256", "PS256":
		private, err = rsa.GenerateKey(rand.Reader, 2048)
	case "ES256":
		private, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	case "Ed25519", "EdDSA":
		_, private, err = ed25519.GenerateKey(rand.Reader)
	default:
		err = fmt.Errorf("no key for %s", alg)
	}
	if err != nil {
		i.t.Fatal(err)
	}
	return Key{Kid: kid, Alg: alg, private: private}
}

// Rotate replaces the issuer's keys with these: tokens signed with the old ones stop
// verifying once a verifier fetches the set again.
func (i *Issuer) Rotate(keys ...Key) {
	i.mu.Lock()
	defer i.mu.Unlock()
	i.retired = append(i.retired, i.keys...)
	i.keys = keys
}

// Requests is how many requests reached path.
func (i *Issuer) Requests(path string) int {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.requests[path]
}

// KeyFor is the current key with kid, or a retired one.
func (i *Issuer) KeyFor(kid string) Key {
	i.mu.Lock()
	defer i.mu.Unlock()
	for _, key := range append(append([]Key{}, i.keys...), i.retired...) {
		if key.Kid == kid {
			return key
		}
	}
	i.t.Fatalf("no key %q", kid)
	return Key{}
}

// Sign signs claims with key, with these extra protected headers (typ, for one).
func (i *Issuer) Sign(key Key, claims map[string]any, headers map[string]any) string {
	i.t.Helper()
	payload, err := json.Marshal(claims)
	if err != nil {
		i.t.Fatal(err)
	}
	protected := jws.NewHeaders()
	_ = protected.Set("kid", key.Kid)
	for name, value := range headers {
		_ = protected.Set(name, value)
	}
	alg, ok := jwa.LookupSignatureAlgorithm(key.Alg)
	if !ok {
		i.t.Fatalf("unknown algorithm %s", key.Alg)
	}
	signed, err := jws.Sign(payload, jws.WithKey(alg, key.private, jws.WithProtectedHeaders(protected)))
	if err != nil {
		i.t.Fatal(err)
	}
	return string(signed)
}

// AccessToken is a JWT access token for API from this issuer, signed with the RSA key,
// lasting five minutes; claims are added or replaced.
func (i *Issuer) AccessToken(claims map[string]any) string {
	return i.AccessTokenWith(i.KeyFor("rsa"), claims)
}

// AccessTokenWith is AccessToken signed with key.
func (i *Issuer) AccessTokenWith(key Key, claims map[string]any) string {
	all := map[string]any{
		"iss":       i.URL,
		"aud":       API,
		"sub":       "user-1",
		"client_id": "app-1",
		"scope":     "openid orders:read",
		"iat":       time.Now().Unix(),
		"exp":       time.Now().Add(5 * time.Minute).Unix(),
	}
	for name, value := range claims {
		if value == nil {
			delete(all, name)
			continue
		}
		all[name] = value
	}
	return i.Sign(key, all, map[string]any{"typ": "at+jwt"})
}

func (i *Issuer) jwks() map[string]any {
	i.mu.Lock()
	defer i.mu.Unlock()
	var keys []any
	for _, key := range i.keys {
		public, err := jwk.PublicKeyOf(key.private)
		if err != nil {
			i.t.Fatal(err)
		}
		_ = public.Set("kid", key.Kid)
		_ = public.Set("use", "sig")
		if key.Alg == "RS256" {
			_ = public.Set("alg", "RS256")
		}
		keys = append(keys, public)
	}
	return map[string]any{"keys": keys}
}

func (i *Issuer) serve(w http.ResponseWriter, r *http.Request) {
	i.mu.Lock()
	i.requests[r.URL.Path]++
	i.mu.Unlock()
	if i.Down.Load() {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	if strings.HasPrefix(r.URL.Path, ManagementPath+"/") {
		i.Management.serve(w, r)
		return
	}
	switch r.URL.Path {
	case "/.well-known/openid-configuration":
		write(w, http.StatusOK, i.discoveryDocument())
	case "/jwks":
		write(w, http.StatusOK, i.jwks())
	case "/oauth2/token":
		i.token(w, r)
	case "/oauth2/introspect":
		i.introspect(w, r)
	case "/oauth2/par":
		i.par(w, r)
	case "/oauth2/revoke":
		i.revoke(w, r)
	case "/oauth2/userinfo":
		i.userinfo(w, r)
	default:
		http.NotFound(w, r)
	}
}

// authenticated checks Basic authentication, each part decoded as the npm package encodes it.
func authenticated(r *http.Request) bool {
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Basic ")
	if !ok {
		return false
	}
	decoded, err := base64.StdEncoding.DecodeString(raw)
	if err != nil {
		return false
	}
	id, secret, ok := strings.Cut(string(decoded), ":")
	if !ok {
		return false
	}
	id, err1 := url.PathUnescape(id)
	secret, err2 := url.PathUnescape(secret)
	return err1 == nil && err2 == nil && id == ClientID && secret == ClientSecret
}

func (i *Issuer) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		write(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
		return
	}
	i.mu.Lock()
	i.TokenForms = append(i.TokenForms, r.PostForm)
	refusal, expiresIn, delay := i.TokenRefusal, i.ExpiresIn, i.TokenDelay
	i.mu.Unlock()
	time.Sleep(delay)
	switch r.PostForm.Get("grant_type") {
	case "authorization_code", "refresh_token":
		clientID := signInClient(r)
		switch {
		case clientID == "":
			write(w, http.StatusUnauthorized, map[string]any{"error": "invalid_client"})
		case refusal != "":
			write(w, http.StatusBadRequest, map[string]any{"error": refusal, "error_description": "a secret detail"})
		case r.PostForm.Get("grant_type") == "authorization_code":
			i.codeGrant(w, r, clientID)
		default:
			i.refreshGrant(w, r, clientID)
		}
		return
	}
	if !authenticated(r) {
		write(w, http.StatusUnauthorized, map[string]any{"error": "invalid_client"})
		return
	}
	if refusal != "" {
		write(w, http.StatusBadRequest, map[string]any{"error": refusal, "error_description": "a secret detail"})
		return
	}
	prefix := map[string]string{
		"client_credentials":                              "service",
		"urn:ietf:params:oauth:grant-type:token-exchange": "exchanged",
	}[r.PostForm.Get("grant_type")]
	if prefix == "" {
		write(w, http.StatusBadRequest, map[string]any{"error": "unsupported_grant_type"})
		return
	}
	body := map[string]any{
		"access_token": fmt.Sprintf("%s-%d", prefix, i.issued.Add(1)),
		"token_type":   "Bearer",
	}
	if expiresIn > 0 {
		body["expires_in"] = expiresIn
	}
	write(w, http.StatusOK, body)
}

func (i *Issuer) introspect(w http.ResponseWriter, r *http.Request) {
	if !authenticated(r) {
		write(w, http.StatusUnauthorized, map[string]any{"error": "invalid_client"})
		return
	}
	_ = r.ParseForm()
	i.mu.Lock()
	answer, ok := i.Introspected[r.PostForm.Get("token")]
	i.mu.Unlock()
	if !ok {
		answer = map[string]any{"active": false}
	}
	write(w, http.StatusOK, answer)
}

// TokenForm is the token endpoint's nth request (from 0).
func (i *Issuer) TokenForm(n int) url.Values {
	i.mu.Lock()
	defer i.mu.Unlock()
	if n >= len(i.TokenForms) {
		i.t.Fatalf("the token endpoint got %d requests, not %d", len(i.TokenForms), n+1)
	}
	return i.TokenForms[n]
}

func write(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
