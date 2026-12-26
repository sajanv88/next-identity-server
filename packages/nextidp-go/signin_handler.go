package nextidp

import (
	"io"
	"net/http"
	"strings"
)

// Sign-in for net/http, which chi, http.ServeMux and gorilla/mux all are.

// Routes answers sign-in's routes: GET <BasePath>/login, GET <BasePath>/callback, POST
// <BasePath>/logout and POST <BasePath>/refresh. Mount it at BasePath: r.Mount("/auth",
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
// Cookie header. That response is marked Cache-Control: private, no-store; a handler mustn't
// replace it with a policy that lets a shared cache keep it. Requests to sign-in's own routes pass through untouched. Use it with chi's
// Use, or wrap a handler. It panics while sign-in isn't set up.
func (i *Idp) Middleware(next http.Handler) http.Handler {
	i.mustSignIn()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if i.IsSignInPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		r, ok := i.readSession(w, r)
		if ok {
			next.ServeHTTP(w, r)
		}
	})
}

// readSession puts the request's session in its context and the refresh's cookies on w, or
// answers 503 itself when the session couldn't be read.
func (i *Idp) readSession(w http.ResponseWriter, r *http.Request) (*http.Request, bool) {
	cookies := strings.Join(r.Header.Values("Cookie"), "; ")
	state, err := i.ReadSession(r.Context(), cookies)
	if err != nil {
		plain(http.StatusServiceUnavailable, sessionStoreFailure).Write(w)
		return r, false
	}
	if len(state.SetCookies) > 0 {
		// The response now carries this person's session: no shared cache may keep it.
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Add("Vary", "Cookie")
	}
	for _, cookie := range state.SetCookies {
		w.Header().Add("Set-Cookie", cookie)
	}
	if state.CookieHeader != cookies {
		r = r.Clone(r.Context())
		r.Header.Del("Cookie")
		if state.CookieHeader != "" {
			r.Header.Set("Cookie", state.CookieHeader)
		}
	}
	return r.WithContext(ContextWithSession(r.Context(), state.Session)), true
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
			if r, ok = i.readSession(w, r); !ok {
				return
			}
			session = SessionFrom(r.Context())
		}
		if session != nil {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			redirect(i.SignInPath(r.URL.RequestURI()), http.StatusFound, nil).Write(w)
			return
		}
		plain(http.StatusUnauthorized, "Sign in first.").Write(w)
	})
}
