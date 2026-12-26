// Package grpcidp is nextidp for gRPC: a server guard that checks each method's scopes, and
// call credentials that send a service token or an exchanged one.
package grpcidp

import (
	"context"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// Methods are the token requirements per full method name, such as
// "/orders.v1.Orders/List": nextidp.Scopes("orders:read").
type Methods map[string]nextidp.TokenOption

// HealthMethods are grpc.health.v1.Health's methods, for Public, so Kubernetes' gRPC probes
// work without a token.
var HealthMethods = []string{
	"/grpc.health.v1.Health/Check",
	"/grpc.health.v1.Health/Watch",
	"/grpc.health.v1.Health/List",
}

// Option tunes a Guard.
type Option func(*Guard)

// Public lets these methods through without a token.
func Public(methods ...string) Option {
	return func(g *Guard) { g.public = append(g.public, methods...) }
}

// MaxStreamAge ends a stream after d with DeadlineExceeded, even while its handler waits on
// it: the handler's context is cancelled, the call ends, and anything it sends or receives
// after that is refused. A send already under way is let finish first. A stream's token is
// checked once, when it opens, so without this a long stream outlives its token.
func MaxStreamAge(d time.Duration) Option {
	return func(g *Guard) { g.maxStreamAge = d }
}

// Guard checks the access token on every call. A method in neither Methods nor Public is
// refused, so a new RPC added without a scope entry can't go out open.
type Guard struct {
	idp          *nextidp.Idp
	methods      Methods
	public       []string
	maxStreamAge time.Duration
}

// NewGuard makes a guard. It refuses a method listed both in methods and as Public, and an
// Idp without Audience.
func NewGuard(idp *nextidp.Idp, methods Methods, opts ...Option) (*Guard, error) {
	g := &Guard{idp: idp, methods: methods}
	for _, opt := range opts {
		opt(g)
	}
	for _, method := range g.public {
		if _, listed := methods[method]; listed {
			return nil, &nextidp.Error{
				Code:    nextidp.CodeMisconfigured,
				Message: "nextidp is misconfigured: " + method + " is both public and listed with scopes.",
			}
		}
	}
	if err := idp.CheckAPI(); err != nil {
		return nil, err
	}
	return g, nil
}

// TokenFrom is the token the guard checked for this call, or nil for a public method.
func TokenFrom(ctx context.Context) *nextidp.AccessToken { return nextidp.TokenFrom(ctx) }

// Unary is the guard for unary calls, for grpc.ChainUnaryInterceptor.
func (g *Guard) Unary() grpc.UnaryServerInterceptor {
	return func(ctx context.Context, req any, info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		checked, trailer, err := g.check(ctx, info.FullMethod)
		if err != nil {
			if trailer != nil {
				_ = grpc.SetTrailer(ctx, trailer)
			}
			return nil, err
		}
		return handler(checked, req)
	}
}

// Stream is the guard for streams, for grpc.ChainStreamInterceptor.
func (g *Guard) Stream() grpc.StreamServerInterceptor {
	return func(srv any, stream grpc.ServerStream, info *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		checked, trailer, err := g.check(stream.Context(), info.FullMethod)
		if err != nil {
			if trailer != nil {
				stream.SetTrailer(trailer)
			}
			return err
		}
		guarded := &guardedStream{ServerStream: stream, ctx: checked}
		if g.maxStreamAge <= 0 {
			return handler(srv, guarded)
		}
		var cancel context.CancelFunc
		guarded.until = time.Now().Add(g.maxStreamAge)
		guarded.ctx, cancel = context.WithDeadline(checked, guarded.until)
		defer cancel()
		// The handler runs apart, so the call can end while it waits in RecvMsg: returning
		// writes the status, which ends the stream and wakes the receive.
		done := make(chan error, 1)
		go func() { done <- handler(srv, guarded) }()
		select {
		case err := <-done:
			return err
		case <-guarded.ctx.Done():
			guarded.end()
			select {
			case err := <-done:
				return err
			default:
				return errStreamExpired
			}
		}
	}
}

var errStreamExpired = status.Error(codes.DeadlineExceeded, "stream_expired")

type guardedStream struct {
	grpc.ServerStream
	ctx   context.Context
	until time.Time
	// sending is held while a message or header goes out, so nothing is sent once the call
	// has ended.
	sending sync.Mutex
	ended   atomic.Bool
}

func (s *guardedStream) Context() context.Context { return s.ctx }

func (s *guardedStream) end() {
	s.sending.Lock()
	s.ended.Store(true)
	s.sending.Unlock()
}

func (s *guardedStream) SendMsg(m any) error {
	s.sending.Lock()
	defer s.sending.Unlock()
	if err := s.expired(); err != nil {
		return err
	}
	return s.ServerStream.SendMsg(m)
}

func (s *guardedStream) SendHeader(header metadata.MD) error {
	s.sending.Lock()
	defer s.sending.Unlock()
	if err := s.expired(); err != nil {
		return err
	}
	return s.ServerStream.SendHeader(header)
}

// RecvMsg checks again after a message arrives, so one received past the age isn't handed on.
func (s *guardedStream) RecvMsg(m any) error {
	if err := s.expired(); err != nil {
		return err
	}
	if err := s.ServerStream.RecvMsg(m); err != nil {
		return err
	}
	return s.expired()
}

func (s *guardedStream) expired() error {
	if s.ended.Load() || (!s.until.IsZero() && !time.Now().Before(s.until)) {
		return errStreamExpired
	}
	return nil
}

// check is the call's context with its token, or the status to refuse it with and the
// trailer carrying the challenge.
func (g *Guard) check(ctx context.Context, method string) (context.Context, metadata.MD, error) {
	if slices.Contains(g.public, method) {
		return ctx, nil, nil
	}
	requirement, listed := g.methods[method]
	if !listed {
		return nil, nil, status.Error(codes.PermissionDenied, "method_not_allowed")
	}
	var authorization string
	if md, ok := metadata.FromIncomingContext(ctx); ok {
		if values := md.Get("authorization"); len(values) == 1 {
			authorization = values[0]
		}
	}
	token, err := g.idp.VerifyBearer(ctx, authorization, requirement)
	if err == nil {
		return nextidp.ContextWithToken(ctx, token), nil, nil
	}
	var refused *nextidp.Error
	if !errors.As(err, &refused) || !nextidp.IsTokenError(err) {
		g.idp.ReportUnchecked(err)
		return nil, nil, status.Error(codes.Unavailable, "temporarily_unavailable")
	}
	// gRPC has no WWW-Authenticate: the challenge goes in a trailer, for clients that want it.
	trailer := metadata.Pairs("www-authenticate", nextidp.BearerChallenge(refused))
	code := codes.Unauthenticated
	if refused.Code == nextidp.CodeInsufficientScope {
		code = codes.PermissionDenied
	}
	return nil, trailer, status.Error(code, string(refused.Code))
}
