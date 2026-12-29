package nextidp

import (
	"io"
	"net/http"
	"strings"
)

// Sign-in for net/http, which chi, http.ServeMux and gorilla/mux all are.

// Routes answers sign-in's routes: GET <BasePath>/login, GET <BasePath>/callback, POST
// <BasePath>/logout, POST <BasePath>/refresh, and with a Store POST
// <BasePath>/backchannel-logout. Mount it at BasePath: r.Mount("/auth",
// idp.Routes()) in chi, mux.Handle("/auth/", idp.Routes()) on a ServeMux. It reads the whole
// path, so never put it behind http.StripPrefix. It panics while sign-in isn't set up.
func (i *Idp) Routes() http.Handler {
	i.mustSignIn()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, MaxSignInFormBytes+1))
		if err != nil {
			plain(http.StatusBadRequest, "The request couldn't be read.").Write(w)
			return
		}
		i.Handle(r.Context(), Request{
			Method: r.Method,
			Target: r.URL.RequestURI(),
			Header: r.Header,
			Body:   body,
		}).Write(w)
	})
}

// Middleware reads each request's session, refreshing it first when its access token is about
// to expire, for [SessionFrom]. A refreshed session's cookies are set before the handler
// writes, so a rotated refresh token always reaches the browser, and the handler sees the new
// Cookie header. That response is sent Cache-Control: private, no-store, whatever the handler
// sets. Requests to sign-in's own routes pass through untouched. Use it with chi's Use, or wrap
// a handler. It panics while sign-in isn't set up.
func (i *Idp) Middleware(next http.Handler) http.Handler {
	i.mustSignIn()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if i.IsSignInPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		if w, r, ok := i.readSession(w, r); ok {
			serveKeptPrivate(next, w, r)
		}
	})
}

// readSession puts the request's session in its context and the refresh's cookies on w, or
// answers 503 itself when the session couldn't be read. With new cookies, the writer it returns
// keeps the response private however the handler sets its cache policy.
func (i *Idp) readSession(w http.ResponseWriter, r *http.Request) (http.ResponseWriter, *http.Request, bool) {
	cookies := strings.Join(r.Header.Values("Cookie"), "; ")
	state, err := i.ReadSession(r.Context(), cookies)
	if err != nil {
		plain(http.StatusServiceUnavailable, sessionStoreFailure).Write(w)
		return w, r, false
	}
	for _, cookie := range state.SetCookies {
		w.Header().Add("Set-Cookie", cookie)
	}
	if len(state.SetCookies) > 0 {
		private := &privateWriter{ResponseWriter: w}
		private.setPrivate()
		w = private
	}
	if state.CookieHeader != cookies {
		r = r.Clone(r.Context())
		r.Header.Del("Cookie")
		if state.CookieHeader != "" {
			r.Header.Set("Cookie", state.CookieHeader)
		}
	}
	return w, r.WithContext(ContextWithSession(r.Context(), state.Session)), true
}

// privateWriter sets Cache-Control: private, no-store and Vary: Cookie as the head is written,
// over whatever the handler set: the response carries this person's session.
type privateWriter struct {
	http.ResponseWriter
	written bool
}

func (p *privateWriter) keepPrivate() {
	if p.written {
		return
	}
	p.written = true
	p.setPrivate()
}

func (p *privateWriter) setPrivate() {
	header := p.Header()
	header.Set("Cache-Control", "private, no-store")
	for _, vary := range header.Values("Vary") {
		for _, name := range strings.Split(vary, ",") {
			if strings.EqualFold(strings.TrimSpace(name), "Cookie") {
				return
			}
		}
	}
	header.Add("Vary", "Cookie")
}

func (p *privateWriter) WriteHeader(code int) {
	if code >= 200 {
		p.keepPrivate()
	}
	p.ResponseWriter.WriteHeader(code)
}

func (p *privateWriter) Write(b []byte) (int, error) {
	p.keepPrivate()
	return p.ResponseWriter.Write(b)
}

func (p *privateWriter) Flush() {
	p.keepPrivate()
	if flusher, ok := p.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// Unwrap lets http.ResponseController reach the writer underneath.
func (p *privateWriter) Unwrap() http.ResponseWriter { return p.ResponseWriter }

// serveKeptPrivate runs next and, when w is a privateWriter, sets the headers again after it,
// panic or not: a handler that writes nothing, or a recoverer around it, writes the head
// afterwards, not through w.
func serveKeptPrivate(next http.Handler, w http.ResponseWriter, r *http.Request) {
	if private, ok := w.(*privateWriter); ok {
		defer private.keepPrivate()
	}
	next.ServeHTTP(w, r)
}

// RequireSession lets a signed-in request through. A signed-out GET or HEAD goes to sign in
// and comes back; anything else is 401. It reads the session itself when Middleware didn't.
// It panics while sign-in isn't set up.
func (i *Idp) RequireSession(next http.Handler) http.Handler {
	i.mustSignIn()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		session, read := sessionReadFrom(r.Context())
		if !read {
			var ok bool
			if w, r, ok = i.readSession(w, r); !ok {
				return
			}
			session = SessionFrom(r.Context())
		}
		if session != nil {
			serveKeptPrivate(next, w, r)
			return
		}
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			redirect(i.SignInPath(r.URL.RequestURI()), http.StatusFound, nil).Write(w)
			return
		}
		plain(http.StatusUnauthorized, "Sign in first.").Write(w)
	})
}
