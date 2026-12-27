package nextidp

import (
	"log/slog"
	"time"
)

// Idp is nextidp for one client of one auth server. Make it once with [New] and share it:
// it's safe for concurrent use, and it keeps the discovery document, the issuer's keys and
// the tokens it gets.
type Idp struct {
	settings settings
	http     httpClient
	logger   *slog.Logger
	now      func() time.Time

	discovered   shared[*discoveryDocument]
	keys         keySet
	introspected introspectionCache
	services     tokenCache
	exchanged    tokenCache
	signIn       *signInState
}

const (
	maxServiceTokens   = 100
	maxExchangedTokens = 500
)

// New checks the settings and returns an *Error with [CodeMisconfigured] naming every one
// that's wrong. It makes no request: discovery and the issuer's keys are fetched on first
// use, so starting never needs the auth server.
func New(config Config) (*Idp, error) {
	s, err := check(config)
	if err != nil {
		return nil, err
	}
	logger := config.Logger
	if logger == nil {
		logger = slog.Default()
	}
	i := &Idp{
		settings:  s,
		http:      newHTTPClient(config.HTTPClient),
		logger:    logger,
		now:       time.Now,
		services:  tokenCache{max: maxServiceTokens},
		exchanged: tokenCache{max: maxExchangedTokens},
	}
	if s.signIn != nil {
		i.signIn = newSignInState(i)
	}
	return i, nil
}

// TokenOption tunes a token check or a token request. Each call says which it reads.
type TokenOption func(*tokenOptions)

type tokenOptions struct {
	scopes   []string
	resource string
	fresh    bool
	origins  []string
}

// Scopes are, for a check, the scopes a token must all hold; for a request, the scopes to ask
// for.
func Scopes(scopes ...string) TokenOption {
	return func(o *tokenOptions) { o.scopes = append(o.scopes, scopes...) }
}

// Resource is the API (RFC 8707) a token is asked for, exactly as the auth server lists it.
func Resource(uri string) TokenOption {
	return func(o *tokenOptions) { o.resource = uri }
}

// Fresh asks for a new token even if one is kept.
func Fresh() TokenOption {
	return func(o *tokenOptions) { o.fresh = true }
}

// Origins are where [Idp.ServiceTransport] may send the token, like
// https://orders.example.com. Default: the origin of the resource.
func Origins(origins ...string) TokenOption {
	return func(o *tokenOptions) { o.origins = append(o.origins, origins...) }
}

func optionsOf(opts []TokenOption) tokenOptions {
	var o tokenOptions
	for _, opt := range opts {
		if opt != nil {
			opt(&o)
		}
	}
	return o
}
