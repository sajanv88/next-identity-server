// Package mcpidp is nextidp for MCP servers built on the MCP Go SDK: the token check its
// RequireBearerToken needs, the protected resource metadata, and the person's token for a
// tool that calls another API through token exchange.
package mcpidp

import (
	"context"
	"errors"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/oauthex"
	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
)

// extraKey is where the checked token goes in auth.TokenInfo.Extra.
const extraKey = "nextidp"

// RequireBearerToken is middleware for the SDK's handler: nextidp checks the token (a
// refused one is 401 or 403 with the challenge naming the scopes and the metadata, one that
// can't be checked is 503), then the SDK's own RequireBearerToken gets the result, so its
// session checks and auth.TokenInfoFromContext work as usual. A tool reads the token with
// TokenOf(req.Extra.TokenInfo). It panics without Audience.
//
//	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)
//	r.Handle("/mcp", mcpidp.RequireBearerToken(idp, nextidp.Scopes("mcp:tools"))(handler))
func RequireBearerToken(idp *nextidp.Idp, opts ...nextidp.TokenOption) func(http.Handler) http.Handler {
	ours := idp.RequireToken(opts...)
	theirs := auth.RequireBearerToken(func(ctx context.Context, _ string, _ *http.Request) (*auth.TokenInfo, error) {
		token := nextidp.TokenFrom(ctx)
		if token == nil {
			return nil, auth.ErrInvalidToken
		}
		return tokenInfo(token), nil
	}, &auth.RequireBearerTokenOptions{
		ResourceMetadataURL: idp.ResourceMetadataURL(),
		// An opaque token whose introspection named no expiry was still checked.
		AllowMissingExpiration: true,
	})
	return func(next http.Handler) http.Handler { return ours(theirs(next)) }
}

// TokenVerifier is the SDK's auth.TokenVerifier over nextidp, for an app that uses the SDK's
// RequireBearerToken directly and puts the scopes in its options. A refused token unwraps to
// auth.ErrInvalidToken; one that can't be checked doesn't, so the SDK answers 500 rather than
// letting it through. RequireBearerToken above answers those 503 with the full challenge.
func TokenVerifier(idp *nextidp.Idp) auth.TokenVerifier {
	if err := idp.CheckAPI(); err != nil {
		panic(err)
	}
	return func(ctx context.Context, token string, _ *http.Request) (*auth.TokenInfo, error) {
		checked, err := idp.VerifyAccessToken(ctx, token)
		if err != nil {
			if nextidp.IsTokenError(err) {
				return nil, refused{err}
			}
			idp.ReportUnchecked(err)
			return nil, errors.New("the token can't be checked now")
		}
		return tokenInfo(checked), nil
	}
}

// refused is a token error that also unwraps to auth.ErrInvalidToken.
type refused struct{ err error }

func (r refused) Error() string   { return r.err.Error() }
func (r refused) Unwrap() []error { return []error{r.err, auth.ErrInvalidToken} }

func tokenInfo(token *nextidp.AccessToken) *auth.TokenInfo {
	return &auth.TokenInfo{
		Scopes:     token.Scopes,
		Expiration: token.ExpiresAt,
		UserID:     token.Subject,
		Extra:      map[string]any{extraKey: token},
	}
}

// TokenOf is the nextidp token behind the SDK's TokenInfo (a tool's req.Extra.TokenInfo), or
// nil. Its Raw is what Idp.ExchangeToken takes, to call another API as the person.
func TokenOf(info *auth.TokenInfo) *nextidp.AccessToken {
	if info == nil {
		return nil
	}
	token, _ := info.Extra[extraKey].(*nextidp.AccessToken)
	return token
}

// Metadata is the protected resource metadata as the SDK's type, for its
// ProtectedResourceMetadataHandler. nextidp's own Idp.ResourceMetadata serves the same.
func Metadata(idp *nextidp.Idp) (*oauthex.ProtectedResourceMetadata, error) {
	document, err := idp.ResourceMetadataDocument()
	if err != nil {
		return nil, err
	}
	return &oauthex.ProtectedResourceMetadata{
		Resource:               document.Resource,
		AuthorizationServers:   document.AuthorizationServers,
		BearerMethodsSupported: document.BearerMethodsSupported,
		ScopesSupported:        document.ScopesSupported,
		ResourceName:           document.ResourceName,
	}, nil
}
