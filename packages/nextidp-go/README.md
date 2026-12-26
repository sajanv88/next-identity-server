# nextidp for Go

Checks access tokens in Go APIs, gRPC services and MCP servers, and gets tokens for services, against [Next-Identity Server](https://github.com/sajanv88/next-identity-server) or any OpenID provider. It's the Go port of [`nextidp`](../nextidp) for Node.js, with the same behaviour and settings.

Signing people in to Go web apps comes next; this first part covers APIs and services.

| Package | For |
| --- | --- |
| `nextidp` | The core, on `net/http`: chi, `http.ServeMux`, gorilla/mux |
| `nextidp/fiberidp` | Fiber v3, on Fiber's own context |
| `nextidp/grpcidp` | gRPC servers (a guard with scopes per method) and clients (call credentials) |
| `nextidp/mcpidp` | MCP servers on the [MCP Go SDK](https://github.com/modelcontextprotocol/go-sdk) |

Go 1.26 or later. An app that doesn't import `fiberidp` or `grpcidp` never compiles Fiber or gRPC.

```sh
go get github.com/sajanv88/next-identity-server/packages/nextidp-go
```

```go
import nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
```

## APIs

### chi and net/http

```go
api, err := nextidp.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_AUDIENCE
if err != nil {
	log.Fatal(err) // names every setting that's wrong
}

r := chi.NewRouter()
r.With(api.RequireToken(nextidp.Scopes("orders:read"))).Get("/orders", orders)

func orders(w http.ResponseWriter, r *http.Request) {
	token := nextidp.TokenFrom(r.Context()) // Subject, ClientID, Scopes, Claims
	json.NewEncoder(w).Encode(listOrders(token.Subject))
}
```

`RequireToken` is `func(http.Handler) http.Handler`, so it goes in chi's `Use` and `With`, or around any handler: `mux.Handle("/orders", api.RequireToken(...)(handler))`.

- A JWT access token (one asked for with `resource`) is checked against the issuer's keys: `typ` at+jwt, so an ID token never passes for one; RS256, PS256, ES256 or Ed25519 (also under its deprecated name, EdDSA); `iss`; `aud` naming `Audience`; and `exp` and `nbf`, with 60 seconds of clock skew. The keys are kept ten minutes, and fetched again for a key ID the set doesn't hold, at most once a minute.
- An opaque token is checked by introspection, with the API's own `ClientID` and `ClientSecret`, and kept a minute. It must name `Audience`, unless `AcceptOwnTokens` lets through one issued to this very client.
- A refused token is 401 (missing or invalid) or 403 (a scope is missing), with the RFC 6750 challenge naming the scopes the route needs. A token that can't be checked, while the auth server is down, is 503: never a pass.
- `VerifyBearer(ctx, header, ...)` and `VerifyAccessToken(ctx, token, ...)` do the same for anything custom, and `TokenRefusal(err)` is the answer to send.

`Audience` is this API's own URI, exactly as the auth server lists it in `OAUTH_RESOURCES`. It's never taken from `Resource`, the API a service asks tokens for.

### Fiber v3

```go
app := fiber.New()
app.Get("/orders", fiberidp.RequireToken(api, nextidp.Scopes("orders:read")), func(c fiber.Ctx) error {
	return c.JSON(listOrders(fiberidp.TokenFrom(c).Subject))
})
```

It works on Fiber's context without converting to `net/http`. Fiber reuses its buffers once a handler returns, so everything `fiberidp` keeps is copied first. The token is also in `c.Context()`, so `nextidp.TokenFrom(c.Context())` works in code shared with a chi app.

## MCP servers

An MCP server is an API whose clients (Claude, Cursor) find the auth server from its protected resource metadata (RFC 9728).

```go
idp, _ := nextidp.New(nextidp.Config{
	Issuer:           "https://auth.example.com",
	Audience:         "https://mcp.example.com/mcp", // listed with `mcp` in OAUTH_RESOURCES
	ClientID:         os.Getenv("IDP_CLIENT_ID"),     // for token exchange
	ClientSecret:     os.Getenv("IDP_CLIENT_SECRET"),
	ResourceMetadata: &nextidp.ResourceMetadataConfig{Scopes: []string{"mcp:tools"}, Name: "Orders"},
})

server := mcp.NewServer(&mcp.Implementation{Name: "orders", Version: "1"}, nil)
mcp.AddTool(server, &mcp.Tool{Name: "list_orders"}, func(ctx context.Context, req *mcp.CallToolRequest, in Input) (*mcp.CallToolResult, Output, error) {
	person := mcpidp.TokenOf(req.Extra.TokenInfo)
	// Never pass the person's token on: trade it for one meant for the orders API.
	token, err := idp.ExchangeToken(ctx, person.Raw, nextidp.Resource("https://orders.example.com"))
	...
})

r := chi.NewRouter()
r.Handle("/mcp", mcpidp.RequireBearerToken(idp, nextidp.Scopes("mcp:tools"))(
	mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)))
r.Handle("/.well-known/oauth-protected-resource/*", idp.ResourceMetadata())
```

`mcpidp.RequireBearerToken` checks the token with nextidp (so a client gets the full challenge, naming the scopes and the metadata, and a token that can't be checked is 503), then hands the result to the SDK's own `RequireBearerToken`, so its session checks and `auth.TokenInfoFromContext` work as usual. `mcpidp.TokenVerifier` is the plain `auth.TokenVerifier` for an app that uses the SDK's middleware directly.

## gRPC

### Servers

```go
guard, err := grpcidp.NewGuard(api, grpcidp.Methods{
	"/orders.v1.Orders/List":   nextidp.Scopes("orders:read"),
	"/orders.v1.Orders/Create": nextidp.Scopes("orders:write"),
}, grpcidp.Public(grpcidp.HealthMethods...))

srv := grpc.NewServer(
	grpc.ChainUnaryInterceptor(guard.Unary()),
	grpc.ChainStreamInterceptor(guard.Stream()),
)

func (s *orders) List(ctx context.Context, req *ordersv1.ListRequest) (*ordersv1.ListResponse, error) {
	token := grpcidp.TokenFrom(ctx)
	...
}
```

- A method in neither `Methods` nor `Public` is refused (`PermissionDenied`, `method_not_allowed`), so a new RPC added without a scope entry can't go out open.
- A missing or bad token is `Unauthenticated`, a missing scope `PermissionDenied`, and a token that can't be checked `Unavailable`. The status message is the error code alone; the challenge goes in the `www-authenticate` trailer.
- `HealthMethods` makes Kubernetes' gRPC probes work without a token.
- A stream's token is checked once, when it opens. `grpcidp.MaxStreamAge(d)` ends a stream after `d` with `DeadlineExceeded`, even one whose handler is waiting to receive, for streams that shouldn't outlive their token. Its handler's context is cancelled, and anything it sends or receives after that is refused. A send already held up because the client stopped reading isn't cut short: it sends nothing new, and holds its stream until the client reads, cancels or disconnects, or a timeout of the server's own ends it.

### Clients

```go
creds := grpcidp.ServiceCredentials(svc, nextidp.Scopes("orders:read"))
conn, err := grpc.NewClient("orders.example.com:443",
	grpc.WithTransportCredentials(credentials.NewTLS(nil)),
	grpc.WithPerRPCCredentials(creds),
	grpc.WithChainUnaryInterceptor(creds.UnaryInterceptor()),
	grpc.WithChainStreamInterceptor(creds.StreamInterceptor()),
)
```

- The credentials need TLS, so gRPC refuses to send the token over plain TCP. `.AllowInsecure()` lets a loopback address through, for local work and tests.
- After a call or stream refused as `Unauthenticated`, the interceptors drop the token, so the next one gets a new one. A stream's refusal usually comes with its first answer, and is seen there. The refused call isn't sent again by itself, since it may not be safe to repeat.
- A service calling on as the person: `grpc.PerRPCCredentials(grpcidp.ExchangedCredentials(svc, token.Raw, nextidp.Resource("https://orders.example.com")))` on that call.

## Calling other APIs

```go
svc, _ := nextidp.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET, IDP_RESOURCE

transport, err := svc.ServiceTransport(nil, nextidp.Scopes("orders:read"))
client := &http.Client{Transport: transport}
response, err := client.Get("https://orders.example.com/orders")

token, err := svc.ServiceToken(ctx, nextidp.Scopes("orders:read")) // or by hand
```

- Each token is kept until a minute before it expires (halfway through a shorter one), per API and scopes, and callers at the same moment share one request. A refusal is never kept. `nextidp.Fresh()` asks again.
- The transport puts the token only on requests to the allowed origins: `nextidp.Origins(...)`, else the origin of the resource. With neither it refuses to start, and a request anywhere else goes out with no token.
- When the API answers 401, the token is dropped, and the request is sent once more with a new one if its body can be sent again.
- `ExchangeToken(ctx, subjectToken, nextidp.Resource(...))` (RFC 8693) is kept the same way, and never past the token it came from.

## Settings

`nextidp.ConfigFromEnv()` reads these; set a field of the `Config` it returns to override one. `New` checks them and returns one error naming every problem. It makes no request: discovery and keys are fetched on first use, so starting never needs the auth server.

| Field | Variable | What it is |
| --- | --- | --- |
| `Issuer` | `IDP_ISSUER` | The auth server, also the OIDC issuer. https, unless it's on this machine or `AllowHTTP` is set. |
| `Audience` | `IDP_AUDIENCE` | For an API: its own URI, as the auth server lists it. |
| `ClientID`, `ClientSecret` | `IDP_CLIENT_ID`, `IDP_CLIENT_SECRET` | A confidential client: for service tokens, token exchange and introspection. |
| `Resource` | `IDP_RESOURCE` | The API a service asks tokens for when a call names none. |
| `ResourceMetadata` | `IDP_RESOURCE_METADATA=true` | Publish the protected resource metadata. `Audience` must be an http(s) URL. |
| `AllowHTTP` | `IDP_ALLOW_HTTP=true` | Allow an `http://` issuer that isn't on this machine. |
| `AcceptOwnTokens` | | Accept an opaque token issued to this very client, without `Audience`. |
| `HTTPClient` | | Makes every request to the auth server. Default: a 10-second timeout. |
| `Logger` | | Gets error codes only, never tokens or secrets. Default `slog.Default()`. |

## Errors

Every error is a `*nextidp.Error` with a `Code`; read it with `errors.As`. `nextidp.IsTokenError(err)` is true for a refused token (`missing_token`, `invalid_token`, `insufficient_scope`); any other error means the token couldn't be checked. Messages never hold a token, a secret or a claim, and `AccessToken` leaves its `Raw` token out of `String`, `%#v` and `slog`.

## Development

```sh
go test -race ./...
go vet ./...
go run honnef.co/go/tools/cmd/staticcheck@v0.8.2 ./...
go run golang.org/x/vuln/cmd/govulncheck@v1.11.0 ./...
```

The tests run against a fake auth server (`internal/fakeissuer`), real chi, Fiber, gRPC and MCP servers, and tokens signed by `jose`, the npm package's library (`testdata/jose_vectors.json`).

Releases are tagged `packages/nextidp-go/vX.Y.Z`: Go requires the tag to start with the module's directory.

## License

[MIT](LICENSE)
