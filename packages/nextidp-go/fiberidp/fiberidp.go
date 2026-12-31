// Package fiberidp is nextidp for Fiber v3: sign-in and sessions for web apps, token checks
// for APIs, and the protected resource metadata. It works on Fiber's own context, without
// converting requests to net/http.
//
// Fiber reuses its buffers: a string read from a fiber.Ctx is valid only inside the handler
// unless the app sets Immutable. Everything this package hands nextidp is copied first,
// because nextidp's caches outlive the request.
package fiberidp

import (
	"bytes"
	"log/slog"
	"net/http"
	"strings"
	"sync"

	"github.com/gofiber/fiber/v3"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

type (
	tokenKey   struct{}
	sessionKey struct{}
)

// sessionRead is what Middleware found; its presence means the session was read.
type sessionRead struct{ session *nextidp.Session }

// SessionFrom is the signed-in session Middleware read for this request, or nil. The same
// session is in c.Context(), for nextidp.SessionFrom in code shared with a net/http app.
func SessionFrom(c fiber.Ctx) *nextidp.Session {
	read, _ := c.Locals(sessionKey{}).(sessionRead)
	return read.session
}

// MinReadBufferSize is the ReadBufferSize a Fiber app needs for sessions kept in cookies: a
// session past 3800 bytes is split across several, and Fiber's default of 8192 bytes refuses
// a Cookie header past it with 431. 16 KB is also Node's limit, so an app sharing cookies with
// a Node one fits both.
const MinReadBufferSize = 16 << 10

// Middleware answers sign-in's routes under BasePath (GET login, GET callback, POST logout,
// POST refresh) and reads every other request's session, refreshing it first when its access
// token is about to expire, for SessionFrom. A refresh's cookies are on the response before the
// handler runs, which sees the new Cookie header, and that response is sent Cache-Control:
// private, no-store, whatever the handler sets. Register it with app.Use, on an app whose
// ReadBufferSize is at least MinReadBufferSize; it logs a warning once when it isn't. It panics
// while sign-in isn't set up.
func Middleware(idp *nextidp.Idp) fiber.Handler {
	if err := idp.CheckSignIn(); err != nil {
		panic(err)
	}
	var checked sync.Once
	return func(c fiber.Ctx) error {
		checked.Do(func() {
			if size := c.App().Config().ReadBufferSize; size < MinReadBufferSize {
				slog.Default().Warn("nextidp: Fiber's ReadBufferSize is too small for a session split across cookies; set it to fiberidp.MinReadBufferSize",
					"read_buffer_size", size)
			}
		})
		if idp.IsSignInPath(c.Path()) {
			body := c.Body()
			if len(body) > nextidp.MaxSignInFormBytes {
				return write(c, plain(http.StatusRequestEntityTooLarge, "Request too large"))
			}
			return write(c, idp.Handle(c.Context(), nextidp.Request{
				Method: strings.Clone(c.Method()),
				Target: string(c.Request().RequestURI()),
				Header: headersOf(c),
				Body:   bytes.Clone(body),
			}))
		}
		answered, refreshed, err := readSession(idp, c)
		if answered {
			return err
		}
		return nextPrivate(c, refreshed)
	}
}

// headersOf copies the headers sign-in reads: fasthttp reuses its buffers.
func headersOf(c fiber.Ctx) http.Header {
	header := http.Header{}
	for _, name := range []string{"Cookie", "Origin", "Sec-Fetch-Site", "Content-Type"} {
		if value := c.Get(name); value != "" {
			header.Set(name, strings.Clone(value))
		}
	}
	return header
}

// readSession puts the request's session in Locals and its context, and a refresh's cookies on
// the response; answered is true when it wrote a 503 instead, refreshed when it set cookies.
func readSession(idp *nextidp.Idp, c fiber.Ctx) (answered, refreshed bool, err error) {
	cookies := strings.Clone(c.Get(fiber.HeaderCookie))
	state, err := idp.ReadSession(c.Context(), cookies)
	if err != nil {
		return true, false, write(c, plain(http.StatusServiceUnavailable, "The session couldn't be read. Try again in a moment."))
	}
	for _, cookie := range state.SetCookies {
		c.Response().Header.Add(fiber.HeaderSetCookie, cookie)
	}
	if state.CookieHeader != cookies {
		c.Request().Header.Del(fiber.HeaderCookie)
		if state.CookieHeader != "" {
			c.Request().Header.Set(fiber.HeaderCookie, state.CookieHeader)
		}
	}
	c.Locals(sessionKey{}, sessionRead{state.Session})
	c.SetContext(nextidp.ContextWithSession(c.Context(), state.Session))
	return false, len(state.SetCookies) > 0, nil
}

// nextPrivate runs the rest of the chain and, when the response carries refreshed cookies, sets
// Cache-Control: private, no-store and Vary: Cookie before it and again after it, panic or not,
// over whatever the handler set. A handler that sends early with c.End() sends its own.
func nextPrivate(c fiber.Ctx, refreshed bool) error {
	if !refreshed {
		return c.Next()
	}
	keepPrivate(c)
	defer keepPrivate(c)
	return c.Next()
}

func keepPrivate(c fiber.Ctx) {
	c.Set(fiber.HeaderCacheControl, "private, no-store")
	c.Vary(fiber.HeaderCookie)
}

// RequireSession is a handler for a route (or app.Use after Middleware) that lets a signed-in
// request through. A signed-out GET or HEAD goes to sign in and comes back; anything else is
// 401. It reads the session itself when Middleware didn't. It panics while sign-in isn't set up.
func RequireSession(idp *nextidp.Idp) fiber.Handler {
	if err := idp.CheckSignIn(); err != nil {
		panic(err)
	}
	return func(c fiber.Ctx) error {
		refreshed := false
		if _, read := c.Locals(sessionKey{}).(sessionRead); !read {
			answered, fresh, err := readSession(idp, c)
			if answered {
				return err
			}
			refreshed = fresh
		}
		if SessionFrom(c) != nil {
			return nextPrivate(c, refreshed)
		}
		if c.Method() == fiber.MethodGet || c.Method() == fiber.MethodHead {
			c.Set(fiber.HeaderCacheControl, "no-store")
			return c.Redirect().Status(fiber.StatusFound).To(idp.SignInPath(string(c.Request().RequestURI())))
		}
		return write(c, plain(http.StatusUnauthorized, "Sign in first."))
	}
}

func plain(status int, text string) nextidp.Response {
	return nextidp.Response{
		Status: status,
		Header: http.Header{"Content-Type": {"text/plain; charset=utf-8"}, "Cache-Control": {"no-store"}},
		Body:   []byte(text),
	}
}

// TokenFrom is the token RequireToken checked for this request, or nil. The same token is in
// c.Context(), for nextidp.TokenFrom in code shared with a net/http app.
func TokenFrom(c fiber.Ctx) *nextidp.AccessToken {
	token, _ := c.Locals(tokenKey{}).(*nextidp.AccessToken)
	return token
}

// RequireToken is a handler (for app.Use or a route) that lets a request through only with
// an access token for this API holding every scope in nextidp.Scopes. A refused token is 401
// or 403 with the RFC 6750 challenge; one that can't be checked is 503. It panics without
// Audience, as nextidp's RequireToken does.
func RequireToken(idp *nextidp.Idp, opts ...nextidp.TokenOption) fiber.Handler {
	if err := idp.CheckAPI(); err != nil {
		panic(err)
	}
	return func(c fiber.Ctx) error {
		authorization := strings.Clone(c.Get(fiber.HeaderAuthorization))
		token, err := idp.VerifyBearer(c.Context(), authorization, opts...)
		if err != nil {
			idp.ReportUnchecked(err)
			return write(c, nextidp.TokenRefusal(err))
		}
		c.Locals(tokenKey{}, token)
		c.SetContext(nextidp.ContextWithToken(c.Context(), token))
		return c.Next()
	}
}

// ResourceMetadata serves the protected resource metadata at its path, and passes every other
// request on. Register it with app.Use, or on the metadata's path. It panics while
// ResourceMetadata is off, as nextidp's does.
func ResourceMetadata(idp *nextidp.Idp) fiber.Handler {
	idp.ResourceMetadata() // the same startup check
	return func(c fiber.Ctx) error {
		response, ok := idp.ResourceMetadataResponse(c.Method(), strings.Clone(c.Path()))
		if !ok {
			return c.Next()
		}
		return write(c, response)
	}
}

// Webhook is a handler for a webhook route (app.Post): each is checked and handed to handler,
// and answered as nextidp's ReceiveWebhook says: 202, RFC 8935's 400, 503 without keys, or 500
// when handler fails. It panics without ClientID, as nextidp's Webhook does.
func Webhook(idp *nextidp.Idp, handler nextidp.WebhookHandler, opts ...nextidp.WebhookOption) fiber.Handler {
	if err := idp.CheckWebhooks(); err != nil {
		panic(err)
	}
	return func(c fiber.Ctx) error {
		// Fiber reuses its buffers: nothing read here outlives the handler.
		contentType := strings.Clone(c.Get(fiber.HeaderContentType))
		return write(c, idp.ReceiveWebhook(c.Context(), c.Method(), contentType, c.Body(), handler, opts...))
	}
}

func write(c fiber.Ctx, response nextidp.Response) error {
	for name, values := range response.Header {
		for _, value := range values {
			c.Response().Header.Add(name, value)
		}
	}
	c.Status(response.Status)
	if len(response.Body) == 0 {
		return nil
	}
	return c.Send(response.Body)
}
