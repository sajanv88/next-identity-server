// Package fiberidp is nextidp for Fiber v3: token checks for APIs, and the protected resource
// metadata. It works on Fiber's own context, without converting requests to net/http.
//
// Fiber reuses its buffers: a string read from a fiber.Ctx is valid only inside the handler
// unless the app sets Immutable. Everything this package hands nextidp is copied first,
// because nextidp's caches outlive the request.
package fiberidp

import (
	"strings"

	"github.com/gofiber/fiber/v3"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

type tokenKey struct{}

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
