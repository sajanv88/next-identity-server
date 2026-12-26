package grpcidp

import (
	"context"
	"net"
	"net/url"
	"strings"
	"sync"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// Credentials put an access token on every call, as gRPC call credentials. They need
// transport security, so gRPC refuses to send the token over plain TCP; AllowInsecure lets a
// loopback address through, for local work and tests.
type Credentials struct {
	token    func(context.Context) (string, error)
	drop     func(string)
	insecure bool

	mu   sync.Mutex
	last string
}

// ServiceCredentials send this service's own token, from Idp.ServiceToken with opts, kept
// until a minute before it expires. Add UnaryInterceptor (and StreamInterceptor) to the
// client too, so a call refused as Unauthenticated drops the token and the next call gets a
// new one; a refused call isn't sent again by itself, since it may not be safe to repeat.
func ServiceCredentials(idp *nextidp.Idp, opts ...nextidp.TokenOption) *Credentials {
	return &Credentials{
		token: func(ctx context.Context) (string, error) { return idp.ServiceToken(ctx, opts...) },
		drop:  idp.DropServiceToken,
	}
}

// ExchangedCredentials send a token for another API, for the same person, from
// Idp.ExchangeToken with the token this service was called with. Use them on one call:
// grpc.PerRPCCredentials(grpcidp.ExchangedCredentials(idp, token.Raw, nextidp.Resource(...))).
func ExchangedCredentials(idp *nextidp.Idp, subjectToken string, opts ...nextidp.TokenOption) *Credentials {
	return &Credentials{
		token: func(ctx context.Context) (string, error) { return idp.ExchangeToken(ctx, subjectToken, opts...) },
		drop:  func(string) {},
	}
}

// AllowInsecure lets these credentials go over plain TCP, but to a loopback address only.
func (c *Credentials) AllowInsecure() *Credentials {
	c.insecure = true
	return c
}

// GetRequestMetadata is the Authorization metadata for a call.
func (c *Credentials) GetRequestMetadata(ctx context.Context, uri ...string) (map[string]string, error) {
	if c.insecure && !secure(ctx) && !loopback(uri) {
		return nil, status.Error(codes.Unauthenticated, "an access token goes over plain TCP to a loopback address only")
	}
	token, err := c.token(ctx)
	if err != nil {
		return nil, status.Error(codes.Unavailable, "no access token")
	}
	c.mu.Lock()
	c.last = token
	c.mu.Unlock()
	return map[string]string{"authorization": "Bearer " + token}, nil
}

// RequireTransportSecurity is true unless AllowInsecure was called.
func (c *Credentials) RequireTransportSecurity() bool { return !c.insecure }

// UnaryInterceptor drops the token after a call refused as Unauthenticated.
func (c *Credentials) UnaryInterceptor() grpc.UnaryClientInterceptor {
	return func(ctx context.Context, method string, req, reply any, cc *grpc.ClientConn, invoker grpc.UnaryInvoker, opts ...grpc.CallOption) error {
		err := invoker(ctx, method, req, reply, cc, opts...)
		c.dropOn(err)
		return err
	}
}

// StreamInterceptor drops the token after a stream refused as Unauthenticated, whether it
// couldn't open or the refusal came with its first answer, as it usually does.
func (c *Credentials) StreamInterceptor() grpc.StreamClientInterceptor {
	return func(ctx context.Context, desc *grpc.StreamDesc, cc *grpc.ClientConn, method string, streamer grpc.Streamer, opts ...grpc.CallOption) (grpc.ClientStream, error) {
		stream, err := streamer(ctx, desc, cc, method, opts...)
		if err != nil {
			c.dropOn(err)
			return nil, err
		}
		return &watchedStream{ClientStream: stream, creds: c}, nil
	}
}

type watchedStream struct {
	grpc.ClientStream
	creds *Credentials
}

func (s *watchedStream) Header() (metadata.MD, error) {
	header, err := s.ClientStream.Header()
	s.creds.dropOn(err)
	return header, err
}

func (s *watchedStream) RecvMsg(m any) error {
	err := s.ClientStream.RecvMsg(m)
	s.creds.dropOn(err)
	return err
}

func (c *Credentials) dropOn(err error) {
	if status.Code(err) != codes.Unauthenticated {
		return
	}
	c.mu.Lock()
	last := c.last
	c.mu.Unlock()
	if last != "" {
		c.drop(last)
	}
}

func secure(ctx context.Context) bool {
	info, ok := credentials.RequestInfoFromContext(ctx)
	if !ok || info.AuthInfo == nil {
		return false
	}
	return credentials.CheckSecurityLevel(info.AuthInfo, credentials.PrivacyAndIntegrity) == nil
}

func loopback(uri []string) bool {
	if len(uri) == 0 {
		return false
	}
	u, err := url.Parse(uri[0])
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
