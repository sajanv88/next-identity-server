package nextidp

import (
	"context"
	"errors"
	"net/http"
)

type tokenKey struct{}

// ContextWithToken returns ctx carrying a checked token, for [TokenFrom]. The adapters call
// it; an app rarely needs to.
func ContextWithToken(ctx context.Context, token *AccessToken) context.Context {
	return context.WithValue(ctx, tokenKey{}, token)
}

// TokenFrom is the token RequireToken (or an adapter's) checked for this request, or nil.
func TokenFrom(ctx context.Context) *AccessToken {
	token, _ := ctx.Value(tokenKey{}).(*AccessToken)
	return token
}

// RequireToken is middleware (chi's Use and With, or any func(http.Handler) http.Handler)
// that lets a request through only with an access token for this API holding every scope in
// [Scopes]; the handler reads it with [TokenFrom]. A refused token is 401 or 403 with the
// RFC 6750 challenge; one that can't be checked is 503. It panics without Audience: that's a
// mistake to find at startup.
func (i *Idp) RequireToken(opts ...TokenOption) func(http.Handler) http.Handler {
	if err := i.CheckAPI(); err != nil {
		panic(err)
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token, err := i.VerifyBearer(r.Context(), r.Header.Get("Authorization"), opts...)
			if err != nil {
				i.ReportUnchecked(err)
				TokenRefusal(err).Write(w)
				return
			}
			next.ServeHTTP(w, r.WithContext(ContextWithToken(r.Context(), token)))
		})
	}
}

// ReportUnchecked logs a token that couldn't be checked, by its code only. A refused token
// isn't logged: that's the caller's mistake, not this server's.
func (i *Idp) ReportUnchecked(err error) {
	if IsTokenError(err) {
		return
	}
	code := "unexpected"
	var e *Error
	if errors.As(err, &e) {
		code = string(e.Code)
	}
	i.logger.Error("nextidp: a token couldn't be checked", "code", code)
}
