package fakeissuer

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"time"
)

// The sign-in half: the authorize step (played by Authorize, for the tests' browser), the code
// and refresh grants with ID tokens, userinfo, pushed authorization requests and revocation.

// PublicClientID is a public client: it names itself in the form, with no secret.
const PublicClientID = "public-app"

// Grant is who an authorize request signs in, and anything to change in it.
type Grant struct {
	Sub string
	// Nonce replaces the nonce the request sent, to play a code minted for another sign-in.
	Nonce *string
}

type issuedCode struct {
	challenge   string
	nonce       string
	redirectURI string
	sub         string
	clientID    string
}

type signInState struct {
	codes    map[string]issuedCode
	pushed   map[string]url.Values
	refresh  map[string]refreshGrant
	revoked  []string
	userinfo []string
}

type refreshGrant struct {
	sub      string
	clientID string
}

func (i *Issuer) signInState() *signInState {
	if i.signIn == nil {
		i.signIn = &signInState{
			codes:   map[string]issuedCode{},
			pushed:  map[string]url.Values{},
			refresh: map[string]refreshGrant{},
		}
	}
	return i.signIn
}

// Authorize plays the authorize endpoint for a sign-in the browser was sent to: the redirect
// back, with a code for the request authorizeURL carries (pushed or not) and its state.
func (i *Issuer) Authorize(authorizeURL string, change ...func(*Grant)) string {
	i.t.Helper()
	u, err := url.Parse(authorizeURL)
	if err != nil {
		i.t.Fatal(err)
	}
	params := u.Query()
	i.mu.Lock()
	defer i.mu.Unlock()
	s := i.signInState()
	if requestURI := params.Get("request_uri"); requestURI != "" {
		pushed, ok := s.pushed[requestURI]
		delete(s.pushed, requestURI)
		if !ok || pushed.Get("client_id") != params.Get("client_id") {
			i.t.Fatal("an unknown or used request_uri")
		}
		params = pushed
	}
	grant := Grant{Sub: "user-1"}
	for _, c := range change {
		c(&grant)
	}
	nonce := params.Get("nonce")
	if grant.Nonce != nil {
		nonce = *grant.Nonce
	}
	code := fmt.Sprintf("code-%d", i.issued.Add(1))
	s.codes[code] = issuedCode{
		challenge:   params.Get("code_challenge"),
		nonce:       nonce,
		redirectURI: params.Get("redirect_uri"),
		sub:         grant.Sub,
		clientID:    params.Get("client_id"),
	}
	return params.Get("redirect_uri") + "?" + url.Values{"code": {code}, "state": {params.Get("state")}}.Encode()
}

// IDToken is an ID token from this issuer for clientID, signed with the RSA key (or, with
// ForgeIDTokens, a key it doesn't publish); claims are added or replaced, nil removes one.
func (i *Issuer) IDToken(clientID string, claims map[string]any) string {
	now := time.Now()
	all := map[string]any{
		"iss":   i.URL,
		"aud":   clientID,
		"sub":   "user-1",
		"email": "user-1@example.test",
		"iat":   now.Unix(),
		"exp":   now.Add(10 * time.Minute).Unix(),
	}
	for name, value := range claims {
		if value == nil {
			delete(all, name)
			continue
		}
		all[name] = value
	}
	key := i.KeyFor("rsa")
	if i.ForgeIDTokens.Load() {
		key = i.NewKey("rsa", "RS256")
	}
	var headers map[string]any
	if i.IDTokenTyp != "" {
		headers = map[string]any{"typ": i.IDTokenTyp}
	}
	return i.Sign(key, all, headers)
}

// signInClient is the client a code or refresh request authenticates as: a confidential one
// by Basic, a public one by client_id; "" if neither.
func signInClient(r *http.Request) string {
	if authenticated(r) {
		return ClientID
	}
	if r.Header.Get("Authorization") == "" && r.PostForm.Get("client_id") == PublicClientID {
		return PublicClientID
	}
	return ""
}

func (i *Issuer) tokensFor(sub, clientID, nonce string, withIDToken bool) map[string]any {
	n := i.issued.Add(1)
	refresh := fmt.Sprintf("refresh-%d", n)
	i.mu.Lock()
	i.signInState().refresh[refresh] = refreshGrant{sub: sub, clientID: clientID}
	expiresIn := i.ExpiresIn
	i.mu.Unlock()
	body := map[string]any{
		"access_token":  fmt.Sprintf("access-%d", n),
		"token_type":    "Bearer",
		"refresh_token": refresh,
		"scope":         "openid profile email offline_access",
	}
	if expiresIn > 0 {
		body["expires_in"] = expiresIn
	}
	if withIDToken {
		claims := map[string]any{"sub": sub}
		if nonce != "" {
			claims["nonce"] = nonce
		}
		i.mu.Lock()
		maps.Copy(claims, i.IDTokenClaims)
		i.mu.Unlock()
		body["id_token"] = i.IDToken(clientID, claims)
	}
	return body
}

func (i *Issuer) codeGrant(w http.ResponseWriter, r *http.Request, clientID string) {
	i.mu.Lock()
	s := i.signInState()
	code, ok := s.codes[r.PostForm.Get("code")]
	delete(s.codes, r.PostForm.Get("code"))
	i.mu.Unlock()
	sum := sha256.Sum256([]byte(r.PostForm.Get("code_verifier")))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	if !ok || code.challenge != challenge || code.redirectURI != r.PostForm.Get("redirect_uri") || code.clientID != clientID {
		write(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant"})
		return
	}
	write(w, http.StatusOK, i.tokensFor(code.sub, clientID, code.nonce, true))
}

func (i *Issuer) refreshGrant(w http.ResponseWriter, r *http.Request, clientID string) {
	i.mu.Lock()
	s := i.signInState()
	grant, ok := s.refresh[r.PostForm.Get("refresh_token")]
	delete(s.refresh, r.PostForm.Get("refresh_token"))
	idTokenSub := i.RefreshIDTokenSub
	i.mu.Unlock()
	if !ok || grant.clientID != clientID {
		write(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant"})
		return
	}
	body := i.tokensFor(grant.sub, clientID, "", false)
	if idTokenSub != "" {
		body["id_token"] = i.IDToken(clientID, map[string]any{"sub": idTokenSub})
	}
	i.mu.Lock()
	delay := i.RefreshAnswerDelay
	i.mu.Unlock()
	time.Sleep(delay)
	write(w, http.StatusOK, body)
}

func (i *Issuer) par(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		write(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
		return
	}
	i.mu.Lock()
	refusal := i.PARRefusal
	i.PARForms = append(i.PARForms, r.PostForm)
	i.mu.Unlock()
	if refusal != "" {
		write(w, http.StatusBadRequest, map[string]any{"error": refusal})
		return
	}
	clientID := signInClient(r)
	if clientID == "" {
		write(w, http.StatusUnauthorized, map[string]any{"error": "invalid_client"})
		return
	}
	if r.PostForm.Has("request_uri") {
		write(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
		return
	}
	pushed := url.Values{}
	maps.Copy(pushed, r.PostForm)
	pushed.Set("client_id", clientID)
	requestURI := fmt.Sprintf("urn:ietf:params:oauth:request_uri:%d", i.issued.Add(1))
	i.mu.Lock()
	i.signInState().pushed[requestURI] = pushed
	i.mu.Unlock()
	write(w, http.StatusCreated, map[string]any{"request_uri": requestURI, "expires_in": 60})
}

func (i *Issuer) revoke(w http.ResponseWriter, r *http.Request) {
	_ = r.ParseForm()
	token := r.PostForm.Get("token")
	i.mu.Lock()
	s := i.signInState()
	s.revoked = append(s.revoked, token)
	status := i.RevocationStatus
	if status == 0 {
		status = http.StatusOK
		delete(s.refresh, token)
	}
	i.mu.Unlock()
	w.WriteHeader(status)
}

func (i *Issuer) userinfo(w http.ResponseWriter, r *http.Request) {
	token, ok := cutBearer(r.Header.Get("Authorization"))
	if !ok {
		write(w, http.StatusUnauthorized, map[string]any{"error": "invalid_token"})
		return
	}
	i.mu.Lock()
	i.signInState().userinfo = append(i.signInState().userinfo, token)
	answer, status := i.UserinfoAnswer, i.UserinfoStatus
	i.mu.Unlock()
	if answer == nil {
		answer = map[string]any{"sub": "user-1", "email": "user-1@example.test"}
	}
	if status == 0 {
		status = http.StatusOK
	}
	write(w, status, answer)
}

func cutBearer(header string) (string, bool) {
	const prefix = "Bearer "
	if len(header) <= len(prefix) || header[:len(prefix)] != prefix {
		return "", false
	}
	return header[len(prefix):], true
}

// Revoked are the tokens revocation was asked about, in order.
func (i *Issuer) Revoked() []string {
	i.mu.Lock()
	defer i.mu.Unlock()
	return append([]string(nil), i.signInState().revoked...)
}

// UserinfoTokens are the access tokens userinfo was asked with, in order.
func (i *Issuer) UserinfoTokens() []string {
	i.mu.Lock()
	defer i.mu.Unlock()
	return append([]string(nil), i.signInState().userinfo...)
}

// Offer turns an optional endpoint on or off in discovery: "userinfo", "end_session", "par"
// or "revocation". All are on to begin with.
func (i *Issuer) Offer(endpoint string, on bool) {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.hidden == nil {
		i.hidden = map[string]bool{}
	}
	i.hidden[endpoint] = !on
}

func (i *Issuer) discoveryDocument() map[string]any {
	i.mu.Lock()
	defer i.mu.Unlock()
	document := map[string]any{
		"issuer":                                i.URL,
		"authorization_endpoint":                i.URL + "/oauth2/authorize",
		"token_endpoint":                        i.URL + "/oauth2/token",
		"jwks_uri":                              i.URL + "/jwks",
		"introspection_endpoint":                i.URL + "/oauth2/introspect",
		"id_token_signing_alg_values_supported": []string{"RS256", "ES256", "Ed25519"},
	}
	optional := map[string][2]string{
		"userinfo":    {"userinfo_endpoint", "/oauth2/userinfo"},
		"end_session": {"end_session_endpoint", "/oauth2/end-session"},
		"par":         {"pushed_authorization_request_endpoint", "/oauth2/par"},
		"revocation":  {"revocation_endpoint", "/oauth2/revoke"},
	}
	for offer, endpoint := range optional {
		if !i.hidden[offer] {
			document[endpoint[0]] = i.URL + endpoint[1]
		}
	}
	return document
}

// LogoutToken is a back-channel logout token for clientID from this issuer, typ logout+jwt,
// for user-1's auth-server session s-1; claims are added or replaced, nil removes one.
func (i *Issuer) LogoutToken(clientID string, claims map[string]any) string {
	return i.LogoutTokenWith(i.KeyFor("rsa"), clientID, claims, "logout+jwt")
}

// LogoutTokenWith is LogoutToken signed with key, with typ as its typ header ("" for none).
func (i *Issuer) LogoutTokenWith(key Key, clientID string, claims map[string]any, typ string) string {
	now := time.Now()
	all := map[string]any{
		"iss":    i.URL,
		"aud":    clientID,
		"sub":    "user-1",
		"sid":    "s-1",
		"iat":    now.Unix(),
		"exp":    now.Add(2 * time.Minute).Unix(),
		"jti":    fmt.Sprintf("logout-%d", i.issued.Add(1)),
		"events": map[string]any{"http://schemas.openid.net/event/backchannel-logout": map[string]any{}},
	}
	for name, value := range claims {
		if value == nil {
			delete(all, name)
			continue
		}
		all[name] = value
	}
	var headers map[string]any
	if typ != "" {
		headers = map[string]any{"typ": typ}
	}
	return i.Sign(key, all, headers)
}
