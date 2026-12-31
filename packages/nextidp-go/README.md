# nextidp for Go

Signs people in to Go web apps, checks access tokens in Go APIs, gRPC services and MCP servers, and gets tokens for services, against [Next-Identity Server](https://github.com/sajanv88/next-identity-server) or any OpenID provider. It's the Go port of [`nextidp`](../nextidp) for Node.js, with the same behaviour and settings, and the same cookies: a Go app reads a session a Node or Python app wrote.

| Package | For |
| --- | --- |
| `nextidp` | The core, on `net/http`: chi, `http.ServeMux`, gorilla/mux |
| `nextidp/fiberidp` | Fiber v3, on Fiber's own context: sign-in and APIs |
| `nextidp/grpcidp` | gRPC servers (a guard with scopes per method) and clients (call credentials) |
| `nextidp/mcpidp` | MCP servers on the [MCP Go SDK](https://github.com/modelcontextprotocol/go-sdk) |

Go 1.26 or later. An app that doesn't import `fiberidp` or `grpcidp` never compiles Fiber or gRPC.

```sh
go get github.com/sajanv88/next-identity-server/packages/nextidp-go
```

```go
import nextidp "github.com/sajanv88/next-identity-server/packages/nextidp-go"
```

## Signing people in

### chi and net/http

```go
idp, err := nextidp.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL, IDP_SECRET
if err != nil {
	log.Fatal(err) // names every setting that's wrong
}

r := chi.NewRouter()
r.Use(idp.Middleware)          // reads each request's session, refreshing it when due
r.Mount("/auth", idp.Routes()) // /auth/login, /auth/callback, /auth/logout, /auth/refresh
r.With(idp.RequireSession).Get("/dashboard", dashboard)

func dashboard(w http.ResponseWriter, r *http.Request) {
	session := nextidp.SessionFrom(r.Context()) // nil when signed out
	fmt.Fprintf(w, "Hello, %s", session.User.Name)
}
```

On an `http.ServeMux`: `mux.Handle("/auth/", idp.Routes())`, `mux.Handle("/dashboard", idp.RequireSession(dashboard))`, and serve `idp.Middleware(mux)`.

- The app's client is registered with the redirect URI `<AppURL>/auth/callback`. `Routes` reads the whole path, so never put it behind `http.StripPrefix`.
- A sign-in is the authorization code flow with PKCE (S256), a state and a nonce, kept in a sealed cookie for ten minutes. The ID token is checked (signature, `iss`, `aud`, `azp`, `exp`, `iat`, `nbf`, the nonce) before the session starts.
- Links: `idp.SignInPath("/orders")` is `/auth/login?returnTo=%2Forders`. It takes `nextidp.Prompt("create")` (an invitation, which opens sign-up), `nextidp.LoginHint(email)`, `nextidp.UILocales("nl-BE", "nl")`, `nextidp.Organization(id)`, and `nextidp.Reauthenticate(false)` for a "Create account" link. `GET /auth/login` passes these on by the same rules, and nothing else from the query. `returnTo` must be a path of this app, checked again once normalised, so `/a/..//evil.example` lands on `AfterSignIn`.
- Sign-out is a form: `<form method="post" action="/auth/logout">`, with `signOutOfIdp=true` to sign out of the auth server too (RP-initiated logout, with the ID token as `id_token_hint` and `AfterSignOut` as the way back). It checks `Origin`, revokes the refresh token, and with `ReauthenticateAfterSignOut` makes the next sign-in ask for the password again. A session kept only in its cookie can't be ended anywhere else: a copy of that cookie made before the sign-out works until it expires. With a store (below), it ends every copy.
- The session is the person (`User`: `ID`, `Email`, `EmailVerified`, `Name`, `Picture`), the ID token's `Claims`, and an `AccessToken` for calling APIs as them. With `Userinfo`, the email, name and picture come from userinfo. The refresh token stays inside nextidp.
- `Middleware` refreshes a session a minute before its access token expires, and sets the new cookies before the handler writes, so a rotated refresh token always reaches the browser. Requests carrying the same refresh token share one refresh, and its result for 30 seconds. Only a refusal (400 or 401) ends the session; while the auth server is down it stays.
- `RequireSession` sends a signed-out `GET` to sign in and back; anything else is 401.
- A failed sign-in lands on `ErrorPath` with `?error=` one of the `nextidp.SignInError` words: `access_denied`, `expired`, `state_mismatch`, `token_failed`, `invalid_id_token`, `refresh_failed`. Show only those (`nextidp.IsSignInError`); `OnError` gets the full `*nextidp.Error`.
- Sessions live in their own cookie (`__Host-nextidp.session` on https), encrypted with `Secrets` and split across cookies past 3800 bytes. Every app sharing a domain and a secret reads the same cookies, whether it runs on Go, Node.js or Python.
- `PushedAuthorization` pushes each sign-in's parameters first (RFC 9126): `PushedAuthorizationAuto` when discovery advertises it, `PushedAuthorizationAlways` to require it. The browser then carries only `client_id` and `request_uri`. A refused push is 503, never an ordinary sign-in.

### Sessions in a store

```go
idp, err := nextidp.New(nextidp.Config{
	// ...
	Store: redisstore.New(redis.NewClient(&redis.Options{Addr: "localhost:6379"})),
})
```

- With `Store`, the cookie holds only a sealed reference, and the session is kept sealed in the store. A sign-out then ends every copy of the cookie, and every instance of the app shares the sessions.
- `POST /auth/backchannel-logout` is added, for back-channel logout (OIDC Back-Channel Logout 1.0): register `<AppURL>/auth/backchannel-logout` as the client's back-channel logout URI. The auth server posts a signed logout token when one of its sessions ends, and the app's sessions from it end at their next request; a token with only `sub` ends every session the person began before it. Next-Identity Server sends one only to an https address on a public network.
- `redisstore.New` takes any go-redis v9 client: a single server, a cluster or a failover client. `nextidp.NewMemoryStore()` is for development, tests and an app that runs as one instance. Anything else implements `nextidp.SessionStore`: `Get`, `Set` with an expiry, `Delete`.
- The keys (`nextidp:<client ID>:session:<id>`, `ended-sid:`, `ended-sub:`) and the sealed records are the npm and Python packages' own, so apps on any of them share a store when they share the client ID and secrets. Apps with different client IDs never see each other's sessions.
- A store that fails is never taken for a signed-out session: `Middleware` answers 503, and `ReadSession` returns `session_store_failed`, whose `Unwrap` is the store's own error.

### Fiber v3

```go
app := fiber.New(fiber.Config{ReadBufferSize: fiberidp.MinReadBufferSize})
app.Use(fiberidp.Middleware(idp)) // answers /auth/*, reads and refreshes the session
app.Get("/dashboard", fiberidp.RequireSession(idp), func(c fiber.Ctx) error {
	return c.SendString("Hello, " + fiberidp.SessionFrom(c).User.Name)
})
```

- `ReadBufferSize`: a session split across cookies makes a Cookie header past Fiber's default of 8 KB, which Fiber refuses with 431. `fiberidp.MinReadBufferSize` (16 KB, Node's limit too) fits it; `Middleware` logs a warning once when the app's is smaller.
- The session is also in `c.Context()`, so `nextidp.SessionFrom(c.Context())` works in code shared with a chi app.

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

## Receiving webhooks

Next-Identity Server can tell a service when someone signs up, is disabled or deleted, signs out everywhere, or when an app or a trusted origin changes. An admin adds the webhook on `/admin/webhooks`, for one of the services they made. Each event is a Security Event Token (RFC 8417) posted to its URL (RFC 8935), signed with the server's keys and addressed to that service's client ID, so nextidp checks it with the issuer's keys and no shared secret. It needs `ClientID` (`IDP_CLIENT_ID`).

```go
handle := func(ctx context.Context, event *nextidp.WebhookEvent) error {
	if event.Type == "user.deleted" {
		return removeCustomer(ctx, event.Payload["user_id"].(string))
	}
	return nil
}

router.Post("/identity-events", idp.Webhook(handle).ServeHTTP) // chi, or mux.Handle with net/http
app.Post("/identity-events", fiberidp.Webhook(idp, handle))   // Fiber v3
```

Each webhook is checked: the content type `application/secevent+jwt`, `typ` secevent+jwt, the issuer's signature, `iss`, `aud` the client ID, a `jti`, and `iat` no older than 5 minutes (`nextidp.WebhookMaxAge`). `event.Type` is `user.created`, `user.updated`, `user.signed_in`, `user.signed_out_everywhere`, `user.disabled`, `user.enabled`, `user.deleted`, `user.credential_changed`, `access.removed`, `client.created`, `client.updated`, `client.disabled`, `client.enabled`, `client.deleted`, `trusted_origin.added`, `trusted_origin.removed`, or `verification` (sent when the webhook is added, and by its Send a test event). `event.Payload` holds ids and fixed words, and `email`, `email_verified` and `name` on account events when the webhook includes personal data.

The handler returning nil answers 202. A webhook that doesn't check out gets RFC 8935's 400 with `err` (`invalid_request`, `invalid_key`, `invalid_issuer`, `invalid_audience`, `authentication_failed`), and the server doesn't send it again, except for `invalid_key`. When the issuer's keys can't be fetched the answer is 503, and when the handler returns an error 500: the server tries again 15 minutes, 1 hour and 8 hours later. A webhook can arrive twice with the same `JTI`, so keep the ones you've handled for a day if a repeat matters. Events can also arrive out of order, since a retry comes after later events: compare each one's `occurred_at` (in the payload) with the last you handled for that account, and ignore an older one. Bodies are read no further than 64 KB, and anything but a POST is 405.

To check one yourself, `idp.VerifyWebhook(ctx, contentType, body)` returns the event, or a `*nextidp.Error` with `CodeInvalidWebhook` whose `WebhookError` is the `err`; `nextidp.WebhookRefusal(err)` is the answer for it.

## Managing accounts (Next-Identity Server)

`management` is a service's side of Next-Identity Server's management API, for a product whose operators manage accounts from its own screens. It's that server's own API, on only with `MANAGEMENT_API=true` there. A lookup answers at once; a sign-out, a disable or an enable **waits for an admin's approval**, so what comes back is a request to check on.

The service needs a confidential client with the management API and its scopes (`management:users.read` to look up, `management:users.manage` to ask and check), and runs on the server, with the client secret in its settings.

```go
mgmt, err := management.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET

user, err := mgmt.FindUser(ctx, management.ByEmail("ada@example.com")) // or ByID; nil if none
request, err := mgmt.Disable(ctx, user.ID,
	management.Until(time.Date(2027, 1, 31, 0, 0, 0, 0, time.UTC)), management.Reason("Chargeback"))
// request.Status == management.RequestPending: store request.ID

later, err := mgmt.Request(ctx, request.ID)
// approved (done), denied (later.Note), expired, failed (later.Problem) or pending

page, err := mgmt.Requests(ctx, management.RequestFilter{Since: lastCheck}) // decided since then, newest first
```

| Method | Scope | Returns |
|---|---|---|
| `FindUser(ctx, ByEmail(...))`, `FindUser(ctx, ByID(...))` | `ScopeUsersRead` | `*User`, or nil |
| `SignOut(ctx, userID)` | `ScopeUsersManage` | A `*Request`: sign out everywhere |
| `Disable(ctx, userID, Until(t), Reason(...))` | `ScopeUsersManage` | A `*Request`: disable, until a time within a year or until enabled |
| `Enable(ctx, userID)` | `ScopeUsersManage` | A `*Request`: enable again |
| `Request(ctx, id)` | `ScopeUsersManage` | The `*Request` as it stands now, or nil |
| `Requests(ctx, RequestFilter{Status, UserID, Since, Page})` | `ScopeUsersManage` | `*RequestPage`: `Requests`, `Page`, `PageCount`, `Total`; 50 a page |

Times are `time.Time` in UTC, and a date that may be missing is a `*time.Time`. Statuses and actions are strings, with constants (`RequestApproved`, `ActionDisable`). A refusal is a `*management.Error` with `Code` `management_refused` and the API's code in `Refusal`: `admin_account`, `not_disabled`, `disabled_by_admin`, `too_many_pending`, `insufficient_scope`, `invalid_token` or `invalid_request`, each a `Refusal...` constant; `management.IsRefusal(err, management.RefusalNotDisabled)` checks one. No answer at all is `management_unavailable`. A token the API refuses is renewed once. `management.URL(...)` points at another address than `<issuer>/api/auth/management`, and `management.HTTPClient(...)` sends through another client than the `Config`'s.

### Organizations

For a platform whose customers are companies, `mgmt.Organizations()` is Next-Identity Server's organization API (`ORGANIZATION_API=true` there). It's for one client only, the one an admin chooses as the platform on the server's Organizations screen; any other, or any before one is chosen, is refused with `not_the_platform`. The platform creates organizations under its own ids, proves their email domains with DNS records, and acts on the accounts at those domains **at once**, without an admin's approval. Accounts elsewhere, and admins', read as none.

A platform's first calls, in order:

```go
orgs := mgmt.Organizations()
me := management.ActingUser("platform-user-7") // who in the platform asked: recorded beside each change

// 1. The customer signs up: make its organization under the platform's own id.
acme, err := orgs.Create(ctx, management.NewOrganization{ID: orgID, Name: "Acme", Domains: []string{"acme.com"}}, me)
// acme.Domains[0].Record.Name and .Value: the TXT record the customer publishes.

// 2. Once it's published, check it.
check, err := orgs.VerifyDomains(ctx, acme.ID, me) // len(check.Missing) == 0

// 3. Give the customer's admin a link to add their identity provider (and directory sync).
link, err := orgs.SetupLink(ctx, acme.ID, management.DirectorySync(), me) // link.URL, valid 24 hours

// 4. Once their sign-in works, require it.
on := true
acme, err = orgs.Settings(ctx, acme.ID, management.Settings{RequireSSO: &on}, me)

// 5. From then on, act on their people at once.
ada, err := orgs.FindAccount(ctx, acme.ID, management.ByEmail("ada@acme.com"))
if ada != nil {
	_, err = orgs.Disable(ctx, acme.ID, ada.ID, management.Reason("Left the company"), me)
}
```

| Method | Scope | Returns |
|---|---|---|
| `Create(ctx, NewOrganization{ID, Name, Domains})` | `ScopeOrganizationsManage` | `*Organization`, with each domain's record |
| `Get(ctx, id)` | `ScopeOrganizationsManage` | `*Organization`, or nil |
| `Rename(ctx, id, name)`, `SetDomains(ctx, id, domains)` | `ScopeOrganizationsManage` | `*Organization`; verified domains it keeps stay verified |
| `VerifyDomains(ctx, id)` | `ScopeOrganizationsManage` | `*DomainCheck`: `Organization`, `Missing` |
| `Settings(ctx, id, Settings{RequireSSO, RequireTwoFactor})` | `ScopeOrganizationsManage` | The `*Organization`; a nil field stays as it is |
| `SetupLink(ctx, id, DirectorySync())` | `ScopeOrganizationsManage` (and `ScopeOrganizationsDirectory` with `DirectorySync`) | `*SetupLink`: `URL`, `ExpiresAt`; single use, valid 24 hours |
| `EndSetupLinks(ctx, id)` | `ScopeOrganizationsManage` | How many were live: ends every setup link and the setup sessions they started |
| `Delete(ctx, id)` | `ScopeOrganizationsManage` | true, or false when there was none; its company sign-in goes with it |
| `Accounts(ctx, id, Page(n))` | `ScopeOrganizationsAccounts` | `*AccountPage`: `Accounts`, `Page`, `PageCount`, `Total`; 50 a page |
| `FindAccount(ctx, id, ByEmail(...))`, `FindAccount(ctx, id, ByID(...))` | `ScopeOrganizationsAccounts` | `*User`, or nil |
| `SignOut(ctx, id, userID)` | `ScopeOrganizationsAccounts` | `*User`, signed out everywhere |
| `Disable(ctx, id, userID, Until(t), Reason(...))` | `ScopeOrganizationsAccounts` | `*User`, disabled until a time within a year or until enabled |
| `Enable(ctx, id, userID)` | `ScopeOrganizationsAccounts` | `*User`; only a disable this organization made |
| `ResetTwoFactor(ctx, id, userID)` | `ScopeOrganizationsAccounts` | `*User`, two-factor off, its passkeys removed, signed out everywhere |
| `Groups(ctx, id, Page(n))` | `ScopeOrganizationsAccounts` | `*GroupPage`: the groups its directory pushed over SCIM, by name, 50 a page |
| `GroupMembers(ctx, id, groupID, Page(n))` | `ScopeOrganizationsAccounts` | `*GroupMembers`: `Group` and its managed `Accounts`, or nil for no such group |
| `AccountGroups(ctx, id, userID)` | `ScopeOrganizationsAccounts` | The `DirectoryGroup`s a managed account is in, and false when there's no such account |
| `Directory(ctx, id)` | `ScopeOrganizationsDirectory` | `*Directory`: `URL` for its identity provider and the `Token` in force (never the token), or nil when directory sync is off on the server |
| `DirectoryToken(ctx, id)` | `ScopeOrganizationsDirectory` | `*DirectoryToken`: `URL`, `Token`, `ExpiresAt`; shown once, and the one before stops at once. Printing or logging it leaves the token out |
| `RevokeDirectoryToken(ctx, id)` | `ScopeOrganizationsDirectory` | true, or false when there was none |

Every change takes `ActingUser(...)`, the platform's user who asked (at most 200 characters, no line breaks), sent as `X-Acting-User`; the server records it and trusts it for nothing. An id is refused before any request when it's empty, `.` or `..`, and sent as one path segment otherwise. Refusals are `*management.Error`s as above, with `not_the_platform`, `exists` (that id is taken), `domain_taken` (another organization claims the domain), `disabled_elsewhere` (an enable for a disable this organization didn't make), `not_disabled`, `admin_account` and `invalid_request` among their codes.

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
| `AppURL` | `IDP_APP_URL` | Turns sign-in on: this app's origin. Requests are rebuilt on it, never on the Host header. |
| `Secrets` | `IDP_SECRET` (comma-separated) | Encrypt the cookies, each at least 32 characters. The first encrypts and every one decrypts, so a secret can be rotated. |
| `Scopes` | `IDP_SCOPES` | What sign-in asks for. Default `openid profile email offline_access`. |
| `BasePath` | | Where sign-in's routes live. Default `/auth`. |
| `AfterSignIn`, `AfterSignOut`, `ErrorPath` | | Paths of this app. Default `/`. |
| `SignOutOfIdP` | | Sign out of the auth server too, by default. |
| `ReauthenticateAfterSignOut` | | The next sign-in after a sign-out asks for the password. |
| `Userinfo` | | Read the email, name and picture from userinfo. |
| `PushedAuthorization` | | `PushedAuthorizationOff` (default), `Auto` or `Always`. |
| `SessionMaxAge` | | How long a session lasts without a refresh. Default 7 days. |
| `CookiePrefix` | | The start of the cookie names. Default `nextidp`. |
| `OnError` | | Told about every sign-in step that failed. Default: a log line with its code. |
| `Store` | | Keep sessions in a store, with back-channel logout. Default: none, the session is its cookie. |

## Errors

Every error is a `*nextidp.Error` with a `Code`; read it with `errors.As`. `nextidp.IsTokenError(err)` is true for a refused token (`missing_token`, `invalid_token`, `insufficient_scope`); any other error means the token couldn't be checked. A refused webhook is `invalid_webhook`, answered with `nextidp.WebhookRefusal(err)`. Messages never hold a token, a secret or a claim, and `AccessToken` and `Session` leave their tokens out of `String`, `%#v` and `slog`.

## Development

```sh
go test -race ./...
go vet ./...
go run honnef.co/go/tools/cmd/staticcheck@v0.8.2 ./...
go run golang.org/x/vuln/cmd/govulncheck@v1.11.0 ./...
```

The tests run against a fake auth server (`internal/fakeissuer`), real chi, Fiber, gRPC and MCP servers, tokens signed by `jose`, the npm package's library (`testdata/jose_vectors.json`), and cookies it sealed (`testdata/sealed_vectors.json`, the same file as the Python package's).

`apps/example-go` is a chi app and a Fiber app on this package, to sign in to and out of against a local auth server; its README says how to run them.

Releases are tagged `packages/nextidp-go/vX.Y.Z`: Go requires the tag to start with the module's directory.

## License

[MIT](LICENSE)
