// Package site holds what the chi and Fiber entry points share: their settings and pages.
package site

import (
	"bytes"
	"errors"
	"html/template"
	"net"
	"net/url"
	"os"
	"strings"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

// Settings are one entry point's: its name on the pages, the address it listens on, and
// nextidp's configuration.
type Settings struct {
	Name   string
	Listen string
	Config nextidp.Config
}

// Load reads EXAMPLE_<prefix>_URL, _CLIENT_ID and _CLIENT_SECRET, beside the examples' shared
// EXAMPLE_AUTH_SERVER_URL and EXAMPLE_SESSION_SECRET. The app listens on 127.0.0.1, at its
// URL's port.
func Load(name, prefix, defaultURL string) (Settings, error) {
	appURL := setting("EXAMPLE_"+prefix+"_URL", defaultURL)
	parsed, err := url.Parse(appURL)
	if err != nil || parsed.Port() == "" {
		return Settings{}, errors.New("EXAMPLE_" + prefix + "_URL needs a port, like " + defaultURL)
	}
	return Settings{
		Name:   name,
		Listen: net.JoinHostPort("127.0.0.1", parsed.Port()),
		Config: nextidp.Config{
			Issuer:       setting("EXAMPLE_AUTH_SERVER_URL", "http://auth.localtest.me:3000"),
			ClientID:     setting("EXAMPLE_"+prefix+"_CLIENT_ID", ""),
			ClientSecret: setting("EXAMPLE_"+prefix+"_CLIENT_SECRET", ""),
			AppURL:       strings.TrimRight(appURL, "/"),
			Secrets:      []string{setting("EXAMPLE_SESSION_SECRET", "")},
			Userinfo:     true,
			AllowHTTP:    true,
			Store:        nextidp.NewMemoryStore(),
		},
	}, nil
}

func setting(name, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(name)); value != "" {
		return value
	}
	return fallback
}

var pages = template.Must(template.New("page").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{{.Title}}</title></head>
<body><main><h1>{{.Title}}</h1>
{{- if .Me}}
<p>Signed in as <strong>{{.Email}}</strong> ({{if .Verified}}verified{{else}}not verified{{end}})</p>
<form method="post" action="/auth/logout">
<button type="submit">Sign out of this app</button>
<button type="submit" name="signOutOfIdp" value="true">Sign out of the auth server too</button>
</form>
{{- else if .Email}}
<p>Signed in as {{.Email}}</p>
{{- else}}
<p><a href="{{.SignIn}}">Sign in</a></p>
{{- end}}
</main></body></html>
`))

type page struct {
	Title, Email, SignIn string
	Me, Verified         bool
}

// Home is the home page: a Sign in link, or who is signed in.
func Home(name string, session *nextidp.Session, signIn string) ([]byte, error) {
	view := page{Title: "Example Go app (" + name + ")", SignIn: signIn}
	if session != nil {
		view.Email = session.User.Email
	}
	return render(view)
}

// Me is the page that needs a session: who it is, and the two ways to sign out.
func Me(session *nextidp.Session) ([]byte, error) {
	verified := session.User.EmailVerified != nil && *session.User.EmailVerified
	return render(page{Title: "Who you are", Email: session.User.Email, Me: true, Verified: verified})
}

func render(view page) ([]byte, error) {
	var out bytes.Buffer
	if err := pages.Execute(&out, view); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
