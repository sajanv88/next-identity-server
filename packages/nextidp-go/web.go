package nextidp

import (
	"net/http"
	"net/url"
	"strings"
)

// MaxSignInFormBytes is the most a sign-in route reads of a form; a bigger one is refused
// with 413.
const MaxSignInFormBytes = 64 << 10

// Request is a request to sign-in's routes with no framework in it: the adapters make one.
type Request struct {
	Method string
	// Target is the path and query as the browser sent them, like /auth/login?returnTo=%2F.
	// The origin is always AppURL's, never the Host header's.
	Target string
	// Header needs Cookie, Origin, Sec-Fetch-Site and Content-Type; anything else is ignored.
	Header http.Header
	// Body is a urlencoded form, at most MaxSignInFormBytes; adapters read one byte more, so
	// a bigger form is refused.
	Body []byte
}

// form is the request's urlencoded form, or nil for anything else.
func (r Request) form() url.Values {
	contentType, _, _ := strings.Cut(r.Header.Get("Content-Type"), ";")
	if !strings.EqualFold(strings.TrimSpace(contentType), "application/x-www-form-urlencoded") ||
		len(r.Body) > MaxSignInFormBytes {
		return nil
	}
	values, err := url.ParseQuery(string(r.Body))
	if err != nil {
		return nil
	}
	return values
}

func (r Request) cookieHeader() string { return strings.Join(r.Header.Values("Cookie"), "; ") }

func redirect(location string, status int, setCookies []string) Response {
	header := http.Header{"Location": {location}, "Cache-Control": {"no-store"}}
	if len(setCookies) > 0 {
		header["Set-Cookie"] = setCookies
	}
	return Response{Status: status, Header: header}
}

func plain(status int, text string) Response {
	return Response{
		Status: status,
		Header: http.Header{"Content-Type": {"text/plain; charset=utf-8"}, "Cache-Control": {"no-store"}},
		Body:   []byte(text),
	}
}

func unavailable() Response {
	return plain(http.StatusServiceUnavailable, "The sign-in service can't be reached. Try again in a moment.")
}

// withQuery is target with its query replaced by query.
func withQuery(target string, query url.Values) string {
	u, err := url.Parse(target)
	if err != nil {
		return target
	}
	u.RawQuery = query.Encode()
	u.Fragment = ""
	return u.String()
}
