package nextidp

import (
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"time"
)

// What an app keeps after a sign-in, and while one is under way, sealed in the npm and Python
// packages' JSON shape (camelCase keys), so the three share cookies and stores.

const (
	flowMaxAge     = 10 * time.Minute
	maxProfileText = 1024
)

// flow is a sign-in under way, between /login and /callback.
type flow struct {
	Verifier string `json:"verifier"`
	State    string `json:"state"`
	Nonce    string `json:"nonce"`
	ReturnTo string `json:"returnTo"`
}

func parseFlow(raw []byte) *flow {
	var fields map[string]any
	if json.Unmarshal(raw, &fields) != nil {
		return nil
	}
	values := make([]string, 4)
	for n, name := range []string{"verifier", "state", "nonce", "returnTo"} {
		value, ok := fields[name].(string)
		if !ok {
			return nil
		}
		values[n] = value
	}
	return &flow{Verifier: values[0], State: values[1], Nonce: values[2], ReturnTo: values[3]}
}

// profile is what userinfo said about the person: these fields only, so the cookie stays small.
type profile struct {
	Email         string `json:"email,omitempty"`
	EmailVerified *bool  `json:"email_verified,omitempty"`
	Name          string `json:"name,omitempty"`
	Picture       string `json:"picture,omitempty"`
}

func (p profile) empty() bool {
	return p.Email == "" && p.EmailVerified == nil && p.Name == "" && p.Picture == ""
}

// profileFrom is the profile fields of a userinfo answer, each at most 1 KB; nil if it has none.
func profileFrom(answer map[string]any) *profile {
	short := func(name string) string {
		text, _ := answer[name].(string)
		if len(text) > maxProfileText {
			return ""
		}
		return text
	}
	p := profile{Email: short("email"), Name: short("name"), Picture: short("picture")}
	if verified, ok := answer["email_verified"].(bool); ok {
		p.EmailVerified = &verified
	}
	if p.empty() {
		return nil
	}
	return &p
}

func parseProfile(value any) *profile {
	fields, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	p := profile{}
	p.Email, _ = fields["email"].(string)
	p.Name, _ = fields["name"].(string)
	p.Picture, _ = fields["picture"].(string)
	if verified, ok := fields["email_verified"].(bool); ok {
		p.EmailVerified = &verified
	}
	return &p
}

// storedSession is what's kept of a sign-in: in its own cookie, or in a store.
type storedSession struct {
	Claims               map[string]any `json:"claims"`
	AccessToken          string         `json:"accessToken"`
	AccessTokenExpiresAt float64        `json:"accessTokenExpiresAt"`
	RefreshToken         string         `json:"refreshToken,omitempty"`
	IDToken              string         `json:"idToken,omitempty"`
	Scope                string         `json:"scope,omitempty"`
	Profile              *profile       `json:"profile,omitempty"`
}

func parseStoredSession(raw []byte) *storedSession {
	var fields map[string]any
	if json.Unmarshal(raw, &fields) != nil {
		return nil
	}
	claims, ok1 := fields["claims"].(map[string]any)
	accessToken, ok2 := fields["accessToken"].(string)
	expiresAt, ok3 := fields["accessTokenExpiresAt"].(float64)
	if !ok1 || !ok2 || !ok3 || math.IsNaN(expiresAt) || math.IsInf(expiresAt, 0) {
		return nil
	}
	optional := make([]string, 3)
	for n, name := range []string{"refreshToken", "idToken", "scope"} {
		switch value := fields[name].(type) {
		case nil:
		case string:
			optional[n] = value
		default:
			return nil
		}
	}
	return &storedSession{
		Claims:               claims,
		AccessToken:          accessToken,
		AccessTokenExpiresAt: expiresAt,
		RefreshToken:         optional[0],
		IDToken:              optional[1],
		Scope:                optional[2],
		Profile:              parseProfile(fields["profile"]),
	}
}

func (s *storedSession) expiresAt() time.Time {
	seconds, fraction := math.Modf(s.AccessTokenExpiresAt)
	return time.Unix(int64(seconds), int64(fraction*1e9))
}

// User is the person signed in: the ID token's standard claims, or userinfo's when it's on.
type User struct {
	// ID is sub: stable for this person at this auth server.
	ID            string
	Email         string
	EmailVerified *bool
	Name          string
	Picture       string
}

// Session is a signed-in session as the app reads it. The refresh token stays inside nextidp.
type Session struct {
	User User
	// Claims are every claim of the ID token, checked.
	Claims map[string]any
	// AccessToken is for calling APIs as this person: Authorization: Bearer <AccessToken>.
	AccessToken          string
	AccessTokenExpiresAt time.Time
	Scope                string
	// CanRefresh is whether there's a refresh token: offline_access was granted.
	CanRefresh bool
}

// String leaves the access token and the claims out of %v and %+v.
func (s *Session) String() string { return "nextidp.Session{user " + s.User.ID + "}" }

// GoString leaves them out of %#v.
func (s *Session) GoString() string { return s.String() }

// LogValue leaves them out of slog output.
func (s *Session) LogValue() slog.Value {
	return slog.GroupValue(slog.String("user", s.User.ID), slog.String("scope", s.Scope))
}

func toSession(stored *storedSession) *Session {
	text := func(name string) string {
		value, _ := stored.Claims[name].(string)
		return value
	}
	p := stored.Profile
	user := User{ID: text("sub"), Email: text("email"), Name: text("name"), Picture: text("picture")}
	if verified, ok := stored.Claims["email_verified"].(bool); ok {
		user.EmailVerified = &verified
	}
	if p != nil {
		// The email and its verification come from one source, never mixed.
		if p.Email != "" {
			user.Email, user.EmailVerified = p.Email, p.EmailVerified
		}
		if p.Name != "" {
			user.Name = p.Name
		}
		if p.Picture != "" {
			user.Picture = p.Picture
		}
	}
	return &Session{
		User:                 user,
		Claims:               cloneClaims(stored.Claims),
		AccessToken:          stored.AccessToken,
		AccessTokenExpiresAt: stored.expiresAt(),
		Scope:                stored.Scope,
		CanRefresh:           stored.RefreshToken != "",
	}
}

type sessionKey struct{}

// sessionRead is what the middleware found, so a request's session is read once.
type sessionRead struct{ session *Session }

// ContextWithSession returns ctx carrying the request's session (nil when signed out), for
// [SessionFrom]. The adapters call it; an app rarely needs to.
func ContextWithSession(ctx context.Context, session *Session) context.Context {
	return context.WithValue(ctx, sessionKey{}, sessionRead{session})
}

// SessionFrom is the signed-in session the middleware read for this request, or nil.
func SessionFrom(ctx context.Context) *Session {
	read, _ := ctx.Value(sessionKey{}).(sessionRead)
	return read.session
}

func sessionReadFrom(ctx context.Context) (*Session, bool) {
	read, ok := ctx.Value(sessionKey{}).(sessionRead)
	return read.session, ok
}
