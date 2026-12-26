package grpcidp_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/grpcidp"
	"github.com/sajanv88/next-identity-server/packages/nextidp-go/internal/fakeissuer"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/mem"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/grpc/test/bufconn"
	"google.golang.org/protobuf/types/dynamicpb"
)

const (
	check = "/grpc.health.v1.Health/Check"
	watch = "/grpc.health.v1.Health/Watch"
)

func newAPI(t *testing.T, issuer *fakeissuer.Issuer) *nextidp.Idp {
	t.Helper()
	api, err := nextidp.New(nextidp.Config{Issuer: issuer.URL, Audience: fakeissuer.API})
	if err != nil {
		t.Fatal(err)
	}
	return api
}

// The health service stands in for an app's own: Check and Watch are guarded with scopes,
// and List is left out of Methods, so it must be refused.
func serveHealth(t *testing.T, guard *grpcidp.Guard, seen func(context.Context)) healthpb.HealthClient {
	t.Helper()
	return serveHealthWith(t, guard, seen, health.NewServer())
}

func serveHealthWith(t *testing.T, guard *grpcidp.Guard, seen func(context.Context), served healthpb.HealthServer) healthpb.HealthClient {
	t.Helper()
	return healthpb.NewHealthClient(serveWith(t, guard, seen, func(server *grpc.Server) { healthpb.RegisterHealthServer(server, served) }))
}

// serveWith serves the guard; options come first, so their interceptors run outside it.
func serveWith(t *testing.T, guard *grpcidp.Guard, seen func(context.Context), register func(*grpc.Server), options ...grpc.ServerOption) *grpc.ClientConn {
	t.Helper()
	listener := bufconn.Listen(1 << 20)
	server := grpc.NewServer(append(options,
		grpc.ChainUnaryInterceptor(guard.Unary(), func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
			if seen != nil {
				seen(ctx)
			}
			return handler(ctx, req)
		}),
		grpc.ChainStreamInterceptor(guard.Stream()),
	)...)
	register(server)
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(server.Stop)
	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return listener.DialContext(ctx) }),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func withToken(token string) context.Context {
	return metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+token)
}

func TestGuard(t *testing.T) {
	issuer := fakeissuer.New(t)
	api := newAPI(t, issuer)
	guard, err := grpcidp.NewGuard(api, grpcidp.Methods{
		check: nextidp.Scopes("orders:read"),
		watch: nextidp.Scopes("orders:admin"),
	})
	if err != nil {
		t.Fatal(err)
	}
	var subject string
	client := serveHealth(t, guard, func(ctx context.Context) {
		if token := grpcidp.TokenFrom(ctx); token != nil {
			subject = token.Subject
		}
	})
	token := issuer.AccessToken(nil)

	if _, err := client.Check(withToken(token), &healthpb.HealthCheckRequest{}); err != nil || subject != "user-1" {
		t.Fatalf("%v %q", err, subject)
	}

	var trailer metadata.MD
	_, err = client.Check(context.Background(), &healthpb.HealthCheckRequest{}, grpc.Trailer(&trailer))
	if status.Code(err) != codes.Unauthenticated || status.Convert(err).Message() != "missing_token" ||
		trailer.Get("www-authenticate")[0] != `Bearer scope="orders:read"` {
		t.Fatalf("%v %v", err, trailer)
	}
	if _, err := client.Check(withToken("a.b.c"), &healthpb.HealthCheckRequest{}); status.Code(err) != codes.Unauthenticated {
		t.Fatal(err)
	}

	stream, err := client.Watch(withToken(token), &healthpb.HealthCheckRequest{})
	if err == nil {
		_, err = stream.Recv()
	}
	if status.Code(err) != codes.PermissionDenied || status.Convert(err).Message() != "insufficient_scope" {
		t.Fatalf("a stream without the scope: %v", err)
	}

	if _, err := client.List(withToken(token), &healthpb.HealthListRequest{}); status.Code(err) != codes.PermissionDenied ||
		status.Convert(err).Message() != "method_not_allowed" {
		t.Fatalf("a method not listed: %v", err)
	}

	issuer.Down.Store(true)
	fresh := issuer.AccessToken(map[string]any{"sub": "user-2"})
	down, _ := grpcidp.NewGuard(newAPI(t, issuer), grpcidp.Methods{check: nil})
	if _, err := serveHealth(t, down, nil).Check(withToken(fresh), &healthpb.HealthCheckRequest{}); status.Code(err) != codes.Unavailable {
		t.Fatalf("keys down: %v", err)
	}
}

func TestPublicMethodsAndMistakes(t *testing.T) {
	issuer := fakeissuer.New(t)
	api := newAPI(t, issuer)
	guard, err := grpcidp.NewGuard(api, grpcidp.Methods{}, grpcidp.Public(grpcidp.HealthMethods...))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := serveHealth(t, guard, nil).Check(context.Background(), &healthpb.HealthCheckRequest{}); err != nil {
		t.Fatalf("a public method: %v", err)
	}

	if _, err := grpcidp.NewGuard(api, grpcidp.Methods{check: nil}, grpcidp.Public(check)); err == nil {
		t.Fatal("a method both public and listed")
	}
	noAudience, _ := nextidp.New(nextidp.Config{Issuer: issuer.URL})
	if _, err := grpcidp.NewGuard(noAudience, grpcidp.Methods{}); err == nil {
		t.Fatal("an Idp without Audience")
	}
}

func TestMaxStreamAge(t *testing.T) {
	issuer := fakeissuer.New(t)
	guard, _ := grpcidp.NewGuard(newAPI(t, issuer), grpcidp.Methods{watch: nil}, grpcidp.MaxStreamAge(200*time.Millisecond))
	stream, err := serveHealth(t, guard, nil).Watch(withToken(issuer.AccessToken(nil)), &healthpb.HealthCheckRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := stream.Recv(); err != nil {
		t.Fatal(err)
	}
	if _, err := stream.Recv(); status.Code(err) != codes.DeadlineExceeded && status.Code(err) != codes.Canceled {
		t.Fatalf("the stream outlived its age: %v", err)
	}
}

// heedlessHealth's Watch sends until sending fails, never looking at its context.
type heedlessHealth struct {
	healthpb.UnimplementedHealthServer
}

func (heedlessHealth) Watch(_ *healthpb.HealthCheckRequest, stream healthpb.Health_WatchServer) error {
	for {
		if err := stream.Send(&healthpb.HealthCheckResponse{Status: healthpb.HealthCheckResponse_SERVING}); err != nil {
			return err
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestMaxStreamAgeEndsAHandlerThatIgnoresItsContext(t *testing.T) {
	issuer := fakeissuer.New(t)
	guard, _ := grpcidp.NewGuard(newAPI(t, issuer), grpcidp.Methods{watch: nil}, grpcidp.MaxStreamAge(200*time.Millisecond))
	stream, err := serveHealthWith(t, guard, nil, heedlessHealth{}).Watch(withToken(issuer.AccessToken(nil)), &healthpb.HealthCheckRequest{})
	if err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	for {
		_, err := stream.Recv()
		if err == nil {
			if time.Since(started) > 2*time.Second {
				t.Fatal("the stream outlived its age")
			}
			continue
		}
		if status.Code(err) != codes.DeadlineExceeded {
			t.Fatalf("got %v", err)
		}
		break
	}
}

const idleChat = "/test.Idle/Chat"

// idleService has one two-way stream whose handler only waits to receive.
var idleService = grpc.ServiceDesc{
	ServiceName: "test.Idle",
	HandlerType: (*any)(nil),
	Streams: []grpc.StreamDesc{{
		StreamName:    "Chat",
		ServerStreams: true,
		ClientStreams: true,
		Handler: func(_ any, stream grpc.ServerStream) error {
			for {
				if err := stream.RecvMsg(&healthpb.HealthCheckRequest{}); err != nil {
					return err
				}
			}
		},
	}},
}

func TestMaxStreamAgeEndsAnIdleStream(t *testing.T) {
	issuer := fakeissuer.New(t)
	guard, _ := grpcidp.NewGuard(newAPI(t, issuer), grpcidp.Methods{idleChat: nil}, grpcidp.MaxStreamAge(200*time.Millisecond))
	conn := serveWith(t, guard, nil, func(server *grpc.Server) { server.RegisterService(&idleService, struct{}{}) })
	ctx, cancel := context.WithTimeout(withToken(issuer.AccessToken(nil)), 5*time.Second)
	defer cancel()
	stream, err := conn.NewStream(ctx, &grpc.StreamDesc{ServerStreams: true, ClientStreams: true}, idleChat)
	if err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	err = stream.RecvMsg(&healthpb.HealthCheckResponse{})
	if status.Code(err) != codes.DeadlineExceeded || time.Since(started) > 2*time.Second {
		t.Fatalf("an idle stream after %v: %v", time.Since(started), err)
	}
}

func TestMaxStreamAgeKeepsAPanicWithinReachOfRecovery(t *testing.T) {
	issuer := fakeissuer.New(t)
	guard, _ := grpcidp.NewGuard(newAPI(t, issuer), grpcidp.Methods{panicky: nil}, grpcidp.MaxStreamAge(time.Minute))
	conn := serveWith(t, guard, nil, func(server *grpc.Server) { server.RegisterService(&panickyService, struct{}{}) },
		grpc.ChainStreamInterceptor(recovery))
	stream, err := conn.NewStream(withToken(issuer.AccessToken(nil)), &grpc.StreamDesc{ServerStreams: true}, panicky)
	if err != nil {
		t.Fatal(err)
	}
	_ = stream.CloseSend()
	if err := stream.RecvMsg(&healthpb.HealthCheckResponse{}); status.Code(err) != codes.Internal {
		t.Fatalf("got %v", err)
	}
}

func recovery(srv any, stream grpc.ServerStream, _ *grpc.StreamServerInfo, handler grpc.StreamHandler) (err error) {
	defer func() {
		if recover() != nil {
			err = status.Error(codes.Internal, "recovered")
		}
	}()
	return handler(srv, stream)
}

// panickyCodec panics while decoding a message, as a broken codec might.
type panickyCodec struct{ encoding.CodecV2 }

func (panickyCodec) Unmarshal(mem.BufferSlice, any) error { panic("a codec's bug") }

func TestMaxStreamAgeKeepsAPanicWhileReceivingWithinReachOfRecovery(t *testing.T) {
	issuer := fakeissuer.New(t)
	guard, _ := grpcidp.NewGuard(newAPI(t, issuer), grpcidp.Methods{idleChat: nil}, grpcidp.MaxStreamAge(time.Minute))
	conn := serveWith(t, guard, nil, func(server *grpc.Server) { server.RegisterService(&idleService, struct{}{}) },
		grpc.ChainStreamInterceptor(recovery), grpc.ForceServerCodecV2(panickyCodec{encoding.GetCodecV2("proto")}))
	stream, err := conn.NewStream(withToken(issuer.AccessToken(nil)), &grpc.StreamDesc{ServerStreams: true, ClientStreams: true}, idleChat)
	if err != nil {
		t.Fatal(err)
	}
	if err := stream.SendMsg(&healthpb.HealthCheckRequest{Service: "x"}); err != nil {
		t.Fatal(err)
	}
	if err := stream.RecvMsg(&healthpb.HealthCheckResponse{}); status.Code(err) != codes.Internal {
		t.Fatalf("got %v", err)
	}
}

const echo = "/test.Echo/Chat"

// echoService answers each message with its service name, received into a dynamic message.
var echoService = grpc.ServiceDesc{
	ServiceName: "test.Echo",
	HandlerType: (*any)(nil),
	Streams: []grpc.StreamDesc{{
		StreamName:    "Chat",
		ServerStreams: true,
		ClientStreams: true,
		Handler: func(_ any, stream grpc.ServerStream) error {
			descriptor := (&healthpb.HealthCheckRequest{}).ProtoReflect().Descriptor()
			request := dynamicpb.NewMessage(descriptor)
			if err := stream.RecvMsg(request); err != nil {
				return err
			}
			service := request.Get(descriptor.Fields().ByName("service")).String()
			return status.Error(codes.FailedPrecondition, service)
		},
	}},
}

func TestMaxStreamAgeReceivesDynamicMessages(t *testing.T) {
	issuer := fakeissuer.New(t)
	guard, _ := grpcidp.NewGuard(newAPI(t, issuer), grpcidp.Methods{echo: nil}, grpcidp.MaxStreamAge(time.Minute))
	conn := serveWith(t, guard, nil, func(server *grpc.Server) { server.RegisterService(&echoService, struct{}{}) })
	stream, err := conn.NewStream(withToken(issuer.AccessToken(nil)), &grpc.StreamDesc{ServerStreams: true, ClientStreams: true}, echo)
	if err != nil {
		t.Fatal(err)
	}
	if err := stream.SendMsg(&healthpb.HealthCheckRequest{Service: "orders"}); err != nil {
		t.Fatal(err)
	}
	err = stream.RecvMsg(&healthpb.HealthCheckResponse{})
	if status.Code(err) != codes.FailedPrecondition || status.Convert(err).Message() != "orders" {
		t.Fatalf("got %v", err)
	}
}

const panicky = "/test.Panicky/Watch"

var panickyService = grpc.ServiceDesc{
	ServiceName: "test.Panicky",
	HandlerType: (*any)(nil),
	Streams: []grpc.StreamDesc{{
		StreamName:    "Watch",
		ServerStreams: true,
		Handler:       func(any, grpc.ServerStream) error { panic("a handler's bug") },
	}},
}

// refusedStream is a stream whose answer is Unauthenticated.
type refusedStream struct{ grpc.ClientStream }

func (refusedStream) RecvMsg(any) error { return status.Error(codes.Unauthenticated, "invalid_token") }

func TestCredentialsDropOnlyTheTokenTheirCallSent(t *testing.T) {
	issuer := fakeissuer.New(t)
	creds := grpcidp.ServiceCredentials(newService(t, issuer))
	const uri = "https://orders.example.com/orders.v1.Orders"
	sent := func(ctx context.Context) string {
		md, err := creds.GetRequestMetadata(ctx, uri)
		if err != nil {
			t.Fatal(err)
		}
		return md["authorization"]
	}
	refused := status.Error(codes.Unauthenticated, "invalid_token")

	var opened string
	stream, _ := creds.StreamInterceptor()(context.Background(), &grpc.StreamDesc{ServerStreams: true}, nil, "/m",
		func(ctx context.Context, _ *grpc.StreamDesc, _ *grpc.ClientConn, _ string, _ ...grpc.CallOption) (grpc.ClientStream, error) {
			opened = sent(ctx)
			return refusedStream{}, nil
		})
	_ = creds.UnaryInterceptor()(context.Background(), "/m", nil, nil, nil,
		func(ctx context.Context, _ string, _, _ any, _ *grpc.ClientConn, _ ...grpc.CallOption) error {
			if got := sent(ctx); got != opened {
				t.Fatalf("%s then %s", opened, got)
			}
			return refused
		})
	fresh := sent(context.Background())
	if fresh == opened {
		t.Fatal("the unary refusal didn't drop its token")
	}
	// The older stream's refusal comes after: it drops its own token, which is gone, not the fresh one.
	_ = stream.RecvMsg(nil)
	_ = stream.RecvMsg(nil)
	if got := sent(context.Background()); got != fresh {
		t.Fatalf("an older stream's refusal dropped the fresh token: %s, then %s", fresh, got)
	}
}

// recordingServer is a health server on a TCP listener that records each call's Authorization.
func recordingServer(t *testing.T, creds credentials.TransportCredentials, address string) (string, func() []string) {
	t.Helper()
	listener, err := net.Listen("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var seen []string
	refuse := true
	options := []grpc.ServerOption{grpc.UnaryInterceptor(func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		md, _ := metadata.FromIncomingContext(ctx)
		mu.Lock()
		defer mu.Unlock()
		seen = append(seen, strings.Join(md.Get("authorization"), ","))
		if refuse { // the first call is refused, as an API does a token revoked early
			refuse = false
			return nil, status.Error(codes.Unauthenticated, "invalid_token")
		}
		return handler(ctx, req)
	}), grpc.StreamInterceptor(func(srv any, stream grpc.ServerStream, _ *grpc.StreamServerInfo, handler grpc.StreamHandler) error {
		md, _ := metadata.FromIncomingContext(stream.Context())
		mu.Lock()
		seen = append(seen, strings.Join(md.Get("authorization"), ","))
		if refuse {
			refuse = false
			mu.Unlock()
			return status.Error(codes.Unauthenticated, "invalid_token")
		}
		mu.Unlock()
		return handler(srv, stream)
	})}
	if creds != nil {
		options = append(options, grpc.Creds(creds))
	}
	server := grpc.NewServer(options...)
	healthpb.RegisterHealthServer(server, health.NewServer())
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(server.Stop)
	return listener.Addr().String(), func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), seen...)
	}
}

func newService(t *testing.T, issuer *fakeissuer.Issuer) *nextidp.Idp {
	t.Helper()
	svc, err := nextidp.New(nextidp.Config{Issuer: issuer.URL, ClientID: fakeissuer.ClientID, ClientSecret: fakeissuer.ClientSecret})
	if err != nil {
		t.Fatal(err)
	}
	return svc
}

func TestServiceCredentialsOverTLS(t *testing.T) {
	issuer := fakeissuer.New(t)
	serverTLS, clientTLS := testCertificates(t)
	address, seen := recordingServer(t, credentials.NewTLS(serverTLS), "127.0.0.1:0")
	creds := grpcidp.ServiceCredentials(newService(t, issuer), nextidp.Scopes("orders:read"))
	conn, err := grpc.NewClient(address,
		grpc.WithTransportCredentials(credentials.NewTLS(clientTLS)),
		grpc.WithPerRPCCredentials(creds),
		grpc.WithChainUnaryInterceptor(creds.UnaryInterceptor()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	client := healthpb.NewHealthClient(conn)

	if _, err := client.Check(context.Background(), &healthpb.HealthCheckRequest{}); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("the first call: %v", err)
	}
	if _, err := client.Check(context.Background(), &healthpb.HealthCheckRequest{}); err != nil {
		t.Fatal(err)
	}
	if got := seen(); len(got) != 2 || got[0] != "Bearer service-1" || got[1] != "Bearer service-2" {
		t.Fatalf("%q: a refused token wasn't dropped", got)
	}
}

func TestServiceCredentialsDropATokenAStreamRefused(t *testing.T) {
	issuer := fakeissuer.New(t)
	serverTLS, clientTLS := testCertificates(t)
	address, seen := recordingServer(t, credentials.NewTLS(serverTLS), "127.0.0.1:0")
	creds := grpcidp.ServiceCredentials(newService(t, issuer), nextidp.Scopes("orders:read"))
	conn, err := grpc.NewClient(address,
		grpc.WithTransportCredentials(credentials.NewTLS(clientTLS)),
		grpc.WithPerRPCCredentials(creds),
		grpc.WithChainStreamInterceptor(creds.StreamInterceptor()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	client := healthpb.NewHealthClient(conn)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	first, err := client.Watch(ctx, &healthpb.HealthCheckRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first.Recv(); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("the first stream: %v", err)
	}
	second, err := client.Watch(ctx, &healthpb.HealthCheckRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := second.Recv(); err != nil {
		t.Fatal(err)
	}
	if got := seen(); len(got) != 2 || got[0] != "Bearer service-1" || got[1] != "Bearer service-2" {
		t.Fatalf("%q: a refused token wasn't dropped", got)
	}
}

func TestServiceCredentialsNeedTLSOrLoopback(t *testing.T) {
	issuer := fakeissuer.New(t)
	address, seen := recordingServer(t, nil, "127.0.0.1:0")

	// gRPC refuses the connection itself, or failing that the call.
	strict := grpcidp.ServiceCredentials(newService(t, issuer))
	conn, err := grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithPerRPCCredentials(strict))
	if err == nil {
		_, err = healthpb.NewHealthClient(conn).Check(context.Background(), &healthpb.HealthCheckRequest{})
		_ = conn.Close()
	}
	if err == nil || len(seen()) != 0 {
		t.Fatalf("a token went over plain TCP: %v", err)
	}

	loose := grpcidp.ServiceCredentials(newService(t, issuer)).AllowInsecure()
	conn, err = grpc.NewClient(address, grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithPerRPCCredentials(loose))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	_, _ = healthpb.NewHealthClient(conn).Check(context.Background(), &healthpb.HealthCheckRequest{})
	if got := seen(); len(got) != 1 || got[0] != "Bearer service-1" {
		t.Fatalf("AllowInsecure on loopback: %q", got)
	}

	metadata, err := loose.GetRequestMetadata(context.Background(), "https://orders.example.com/orders.v1.Orders")
	if err == nil || metadata != nil {
		t.Fatal("AllowInsecure sent a token over plain TCP to another host")
	}
}

func TestExchangedCredentials(t *testing.T) {
	issuer := fakeissuer.New(t)
	creds := grpcidp.ExchangedCredentials(newService(t, issuer), issuer.AccessToken(nil), nextidp.Resource("https://orders.example.test"))
	if !creds.RequireTransportSecurity() {
		t.Fatal("exchanged credentials don't need TLS")
	}
	got, err := creds.AllowInsecure().GetRequestMetadata(context.Background(), "https://localhost:50051/orders.v1.Orders")
	if err != nil || got["authorization"] != "Bearer exchanged-1" {
		t.Fatalf("%v %v", got, err)
	}
	if form := issuer.TokenForm(0); form.Get("resource") != "https://orders.example.test" {
		t.Fatalf("%v", form)
	}
}

// testCertificates is a self-signed certificate for 127.0.0.1, made for the test run.
func testCertificates(t *testing.T) (*tls.Config, *tls.Config) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "nextidp test"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	certificate, _ := x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(certificate)
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}, MinVersion: tls.VersionTLS13},
		&tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS13}
}
