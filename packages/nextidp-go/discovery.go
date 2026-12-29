package nextidp

import (
	"context"
	"net/url"
	"strconv"
	"sync"
	"time"
)

// The auth server's endpoints, from its discovery document (OpenID Connect Discovery 1.0),
// instead of hard-coded paths.

const discoveryLifetime = time.Hour

type discoveryDocument struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	JWKSURI               string `json:"jwks_uri"`
	UserinfoEndpoint      string `json:"userinfo_endpoint,omitempty"`
	RevocationEndpoint    string `json:"revocation_endpoint,omitempty"`
	IntrospectionEndpoint string `json:"introspection_endpoint,omitempty"`
	EndSessionEndpoint    string `json:"end_session_endpoint,omitempty"`
	PAREndpoint           string `json:"pushed_authorization_request_endpoint,omitempty"`
	IDTokenAlgorithms     []any  `json:"id_token_signing_alg_values_supported,omitempty"`
}

// parseDiscovery checks a discovery document. Its issuer must be the one it was fetched for
// (Discovery 4.3), or tokens could be accepted from a server that only claims to be it.
func parseDiscovery(a answer, issuer string) (*discoveryDocument, error) {
	var document discoveryDocument
	if err := a.json(&document); err != nil {
		return nil, newError(CodeDiscoveryFailed, "The discovery document isn't JSON.")
	}
	required := []string{document.AuthorizationEndpoint, document.TokenEndpoint, document.JWKSURI}
	optional := []string{
		document.UserinfoEndpoint, document.RevocationEndpoint, document.IntrospectionEndpoint,
		document.EndSessionEndpoint, document.PAREndpoint,
	}
	for _, endpoint := range required {
		if !isHTTPURL(endpoint) {
			return nil, newError(CodeDiscoveryFailed, "The discovery document is missing endpoints.")
		}
	}
	for _, endpoint := range optional {
		if endpoint != "" && !isHTTPURL(endpoint) {
			return nil, newError(CodeDiscoveryFailed, "The discovery document is missing endpoints.")
		}
	}
	if withoutTrailingSlashes(document.Issuer) != issuer {
		return nil, newError(CodeDiscoveryFailed, "The discovery document names a different issuer.")
	}
	return &document, nil
}

func isHTTPURL(value string) bool {
	u, err := url.Parse(value)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != ""
}

func (i *Idp) discovery(ctx context.Context) (*discoveryDocument, error) {
	return i.discovered.get(ctx, i.now(), func(ctx context.Context) (*discoveryDocument, time.Duration, error) {
		got, err := i.http.get(ctx, i.settings.issuer+"/.well-known/openid-configuration", nil)
		if err != nil {
			return nil, 0, newError(CodeDiscoveryFailed, "The auth server didn't answer.")
		}
		if !got.ok() {
			return nil, 0, &Error{
				Code:    CodeDiscoveryFailed,
				Message: "Discovery answered " + strconv.Itoa(got.status) + ".",
				Status:  got.status,
			}
		}
		document, err := parseDiscovery(got, i.settings.issuer)
		return document, discoveryLifetime, err
	})
}

// shared is one value fetched at a time and kept for as long as its fetch says; concurrent
// callers wait for the same fetch. A failure isn't kept: the next caller tries again.
type shared[T any] struct {
	mu      sync.Mutex
	value   T
	until   time.Time
	pending *pendingFetch[T]
}

type pendingFetch[T any] struct {
	done  chan struct{}
	value T
	err   error
}

func (s *shared[T]) get(ctx context.Context, now time.Time,
	fetch func(context.Context) (T, time.Duration, error),
) (T, error) {
	return s.load(ctx, now, fetch, false)
}

// refresh fetches again even while the kept value is current, and replaces it only when
// the fetch succeeds.
func (s *shared[T]) refresh(ctx context.Context, now time.Time,
	fetch func(context.Context) (T, time.Duration, error),
) (T, error) {
	return s.load(ctx, now, fetch, true)
}

func (s *shared[T]) load(ctx context.Context, now time.Time,
	fetch func(context.Context) (T, time.Duration, error), force bool,
) (T, error) {
	s.mu.Lock()
	if !force && now.Before(s.until) {
		value := s.value
		s.mu.Unlock()
		return value, nil
	}
	p := s.pending
	if p == nil {
		p = &pendingFetch[T]{done: make(chan struct{})}
		s.pending = p
		// Not the first caller's context: the others wait on this fetch too, and the
		// request timeout bounds it.
		go func(ctx context.Context) {
			value, lifetime, err := fetch(ctx)
			s.mu.Lock()
			p.value, p.err = value, err
			if err == nil {
				s.value, s.until = value, now.Add(lifetime)
			}
			s.pending = nil
			s.mu.Unlock()
			close(p.done)
		}(context.WithoutCancel(ctx))
	}
	s.mu.Unlock()
	select {
	case <-p.done:
		return p.value, p.err
	case <-ctx.Done():
		var zero T
		return zero, newError(CodeDiscoveryFailed, "The request was cancelled.")
	}
}
