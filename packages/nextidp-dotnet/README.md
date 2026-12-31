# nextidp for .NET

Sign-in for ASP.NET Core web apps, and OAuth for APIs, gRPC services, MCP servers and background services, against [Next-Identity Server](https://github.com/sajanv88/next-identity-server) or any OpenID provider. It's the .NET side of [`nextidp` on npm](https://www.npmjs.com/package/nextidp) and [on PyPI](https://pypi.org/project/nextidp/), with the same settings and the same behaviour:

- **Sign-in** through ASP.NET Core's own cookie and OpenID Connect handlers: code flow with PKCE, pushed authorization requests, tokens refreshed before they expire (one request per refresh token, however many requests arrive together), userinfo, and sign-out of the app or of the auth server too.
- **Sessions in a distributed cache** (Redis, SQL Server, Postgres), with **back-channel logout**: the auth server can end a session from its side.
- **Access token checks.** A JWT is checked locally against the issuer's keys (RS256, PS256, ES256 or Ed25519), and an opaque token by introspection. Then its scopes are checked, with RFC 6750's 401 and 403 challenges. A token that can't be checked gets a 503, never a pass.
- **Protected resource metadata** (RFC 9728), so MCP clients find the auth server on their own.
- **Token exchange** (RFC 8693), so an MCP server or an API calls the next API as the person instead of passing their token on.
- **Service tokens** (client credentials), cached, and sent by an `HttpClient` or gRPC client to your API only.
- **The management API's client**, for a service that looks up Next-Identity Server's accounts and asks for sign-outs, disables and enables, which an admin approves.

It builds on ASP.NET Core's own authentication and authorization, so `[Authorize]`, `RequireAuthorization()`, policies, Minimal APIs, controllers, Razor Pages, Blazor and gRPC services all work with it.

| Package | For |
|---|---|
| `NextIdp` | The core, without ASP.NET Core: token checks, service tokens, token exchange, `HttpClient` handlers, the management API's client. For worker services and console apps. |
| `NextIdp.AspNetCore` | Web apps: sign-in and the session. APIs, gRPC services and MCP servers: the bearer handler, scopes, challenges, the metadata endpoint. |
| `NextIdp.Grpc` | gRPC clients: service tokens and exchanged tokens as call credentials. |

They target .NET 10 and .NET 11, and `NextIdp` works with Native AOT.

```sh
dotnet add package NextIdp.AspNetCore
```

## Signing people in

Register the app on the auth server first: a web client (confidential, with a secret) or a public one, with the redirect URI `https://app.example.com/auth/callback`, and `https://app.example.com/` as its post-logout redirect URI if it signs people out of the auth server too.

```csharp
var builder = WebApplication.CreateBuilder(args);

builder.Services.AddNextIdp(builder.Configuration)  // Issuer, ClientId, ClientSecret, AppUrl: the NextIdp section, else IDP_*
    .AddSignIn(signIn => signIn.Userinfo = true);   // the email and the name from userinfo

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapNextIdp();                                   // /auth/login, /auth/callback, /auth/logout

app.MapGet("/", async (HttpContext context) =>
    await context.GetNextIdpSessionAsync() is { } session ? $"Hello, {session.Name}" : "Signed out");
app.MapGet("/orders", () => "…").RequireAuthorization();

app.Run();
```

`AddSignIn()` sets up ASP.NET Core's cookie handler (`NextIdp.Cookies`, the app's default scheme unless it has one) and OpenID Connect handler (`NextIdp.OpenIdConnect`): the code flow with PKCE, the claims under their OIDC names (`sub`, `email`, `name`), and the tokens kept in the session. A page that needs a session sends a signed-out visitor to `/auth/login?returnTo=` the page; a form post or a fetch gets a 401 instead.

| Route | What it does |
|---|---|
| `GET /auth/login?returnTo=/path` | Starts a sign-in and comes back to `returnTo` (paths of this app only). Takes `prompt`, `reauthenticate=false`, `login_hint`, `ui_locales` and `organization` too. |
| `GET /auth/callback` | Finishes it: the redirect URI you registered. The OpenID Connect handler answers it. |
| `POST /auth/logout` | Revokes the refresh token and ends this app's session. With `signOutOfIdp=true`, the auth server's too. Forms from this app's own pages only: it checks `Origin`. |
| `POST /auth/backchannel-logout` | With a [session store](#sessions-in-a-store-and-back-channel-logout) only: the auth server ends a session. |

The query passes on `prompt` only when every value is `login`, `consent`, `select_account` or `create` (sign-up first, for an invitation), `login_hint` trimmed and no longer than an email address, `ui_locales` as up to 10 tags like `nl` or `nl-BE`, and `organization` (your platform's id of the organization someone is signing in to, whose name and company sign-in the sign-in page then shows first) as a UUID, lowercased. Nothing else in the query reaches the auth server. These are the npm package's rules, and [its README](https://www.npmjs.com/package/nextidp#the-routes) says what each one is for.

```html
<a href="/auth/login?returnTo=/orders">Sign in</a>
<a href="/auth/login?reauthenticate=false">Create account</a>
<form method="post" action="/auth/logout">
  <button>Sign out</button>
  <button name="signOutOfIdp" value="true">Sign out of the auth server too</button>
</form>
```

### The session

```csharp
var session = await context.GetNextIdpSessionAsync(); // null when nobody is signed in
// session.Subject, Email, EmailVerified, Name, Picture, SessionId (sid), AccessToken,
// AccessTokenExpiresAt, Scope, CanRefresh, User (the ClaimsPrincipal)
```

A minute before the access token expires, the next request refreshes it. Requests that arrive together share one refresh per refresh token, and its answer is kept 30 seconds, because the auth server rotates refresh tokens. The new tokens go back into the cookie, so the rotated one always reaches the browser. Only a 400 or 401 from the token endpoint ends the session; if the auth server doesn't answer, the session stays as it is and the next request tries again. Checking costs nothing while no refresh is due: it reads one date from the ticket.

The ID token is checked against nextidp's own key cache, so Ed25519 works here as it does for access tokens. nextidp also checks its `nonce` against the one this sign-in sent. ASP.NET Core's handler alone skips that check in the code flow when the token names a nonce it has no cookie for.

With `Userinfo` on, nextidp asks userinfo after the code exchange and keeps only `email`, `email_verified`, `name` and `picture`, 1 KB each. An email comes with userinfo's own `email_verified` or none. If userinfo fails, or answers for another `sub`, the sign-in goes ahead with the ID token's claims and a warning is logged.

### Pushing the sign-in first (PAR)

`PushedAuthorization` is `Auto` by default, as in ASP.NET Core's handler: when discovery advertises `pushed_authorization_request_endpoint` (Next-Identity Server does), `/auth/login` posts the sign-in's parameters to the auth server first (RFC 9126), and the browser carries only `client_id` and a one-time `request_uri`. `Required` always pushes, and `Off` never does. When a push is refused or gets no answer, or `Required` meets a server without the endpoint, `/auth/login` answers 503 and logs `pushed_authorization_failed`. It never falls back to an ordinary sign-in.

### When a sign-in fails

The browser goes to `ErrorPath?error=<code>`, so your page can explain. Check the code with `NextIdpSignInErrors.IsSignInErrorCode(code)` before showing anything from the query.

| Code | Meaning |
|---|---|
| `access_denied` | The person chose Deny. |
| `expired` | The sign-in took more than 10 minutes, or its cookie was lost. |
| `state_mismatch` | The answer wasn't for a sign-in this browser started. |
| `token_failed` | The auth server refused the code. |
| `invalid_id_token` | The ID token's signature, issuer, audience, expiry or nonce was wrong. |

### More than one replica

The session cookie is protected with ASP.NET Core's Data Protection keys. By default each machine keeps its own, so with two pods a person signed in on one is signed out on the next. Share the key ring (`PersistKeysToStackExchangeRedis`, a mounted volume, or blob storage). A session store doesn't replace this: the cookie and the stored session are both protected with those keys. nextidp logs a warning at startup when the keys are kept on this machine only and the app isn't in Development.

### Sessions in a store, and back-channel logout

By default the whole session, tokens included, is in the cookie, and the auth server has no way to reach it. With a store, the session is kept in the app's `IDistributedCache` and the cookie holds only its key:

```csharp
builder.Services.AddStackExchangeRedisCache(redis => redis.Configuration = builder.Configuration["Redis"]);
builder.Services.AddNextIdp(builder.Configuration)
    .AddSignIn()
    .AddDistributedSessionStore();
```

Any `IDistributedCache` works: Redis, SQL Server, Postgres, or `AddDistributedMemoryCache()` for one instance. Without one, the app refuses to start. Each session is protected with Data Protection before it's stored, so a copy of the cache holds no readable token, and the replicas need the shared key ring in any case. Keys are `nextidp:<client id>:session:<random id>`, so apps sharing one cache never see each other's sessions. Signing out deletes the stored session, so a copied cookie is worth nothing afterwards.

The store adds `POST /auth/backchannel-logout`. Register `https://app.example.com/auth/backchannel-logout` as the client's back-channel logout URI on the auth server. When a session ends there (a sign-out, or its sessions revoked), the auth server posts a signed logout token. nextidp checks it the way the npm and Python packages do: signature, issuer, audience, expiry, the logout event, a `sid` or a `sub`, no `nonce`, and `typ` logout+jwt when there is one. It then marks the session ended in the cache, and the next request with it is signed out. A token with a `sid` ends the app's sessions from that one auth-server session; one with only a `sub` ends every session of that person that began before it. A token that doesn't check out gets a 400, and a cache that fails gets a 500. Next-Identity Server sends logout tokens only to an https address on a public network, and only for sessions whose app holds a refresh token (`offline_access`).

The store also covers a race between replicas. The auth server rotates refresh tokens, so when two replicas refresh the same session at once, one of them gets a refusal for the token the other just used. Before ending a session over a refused refresh, nextidp reads the store again, and keeps the session if another replica already stored newer tokens.

### Calling an API as the person

```csharp
builder.Services.AddHttpClient("orders", client => client.BaseAddress = new("https://orders.example.com"))
    .AddNextIdpUserToken();
```

The handler puts the signed-in person's access token on the client's requests to its API only (the listed `origins`, else the client's `BaseAddress`, else the origin of `Resource`), refreshed first if it was due. Set `Resource` (IDP_RESOURCE) to that API's URI, so the access token is a JWT the API can check.

An app that both signs people in and serves an API adds both, in either order, with `AddApi(api => api.ProtectAll = false)`. Pages keep the session cookie as their default scheme, and the API's endpoints check bearer tokens through `RequireScopes(...)`, which names nextidp's bearer scheme itself.

## Protecting an API

```csharp
var builder = WebApplication.CreateBuilder(args);

builder.Services.AddNextIdp(builder.Configuration)                // the NextIdp section, else IDP_*
    .AddApi(api => api.Audience = "https://orders.example.com"); // exactly as in OAUTH_RESOURCES

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/orders", (HttpContext context) => ListOrders(context.GetNextIdpToken()!.Subject))
   .RequireScopes("orders:read");
app.MapGet("/health", () => "ok").AllowAnonymous();

app.Run();
```

```json
{
  "NextIdp": {
    "Issuer": "https://auth.example.com"
  }
}
```

`AddApi()` adds the bearer handler as the `NextIdp` authentication scheme, the default when the app has no other. **Every endpoint then needs a token** unless it's marked `AllowAnonymous()` or `[AllowAnonymous]`: an endpoint someone forgot to protect is refused, not open. `api.ProtectAll = false` turns that off.

The apps that call the API ask for tokens with `resource` set to its URI, and must be linked to it on the auth server. Their access tokens are then JWTs for this API.

### Scopes

`RequireScopes` works on endpoints and route groups, and `[RequireScopes]` on controllers and actions. Every scope named is needed: a group's and an endpoint's add up, and so do a controller's and an action's.

```csharp
var orders = app.MapGroup("/orders").RequireScopes("orders:read");
orders.MapPost("/", CreateOrder).RequireScopes("orders:write"); // needs both

[ApiController, Route("invoices"), RequireScopes("invoices:read")]
public class InvoicesController : ControllerBase { ... }
```

A request without a token gets a 401 with `WWW-Authenticate: Bearer scope="orders:read"`. A bad token gets a 401 with `error="invalid_token"`, and a missing scope a 403 with `error="insufficient_scope"`. Each one names every scope the route needs, and the metadata when it's on. The body is RFC 6750's `{ "error", "error_description" }`.

### The token

`HttpContext.GetNextIdpToken()` returns the checked token:

| Property | What it is |
|---|---|
| `Subject` | `sub`: the person, or for a service calling as itself, its client ID |
| `ClientId` | The app the token was issued to |
| `IsService` | A service calling as itself (client credentials), with no person involved |
| `Scopes`, `Audience`, `ExpiresAt` | As the token says |
| `Claims` | Every claim, as `JsonElement`s |
| `Raw` | The token as sent: for token exchange, never to pass on to another API |

`HttpContext.User` holds the same claims, with `sub` as the name. Outside ASP.NET Core, `IAccessTokenVerifier.VerifyBearerAsync(authorizationHeader, scopes)` does the same check, and `BearerChallenge.For(error)` gives the challenge to answer with.

### How tokens are checked

- **A JWT is checked locally**, with no call to the auth server per request. nextidp checks the signature against the issuer's published keys, then `typ` at+jwt (so no other kind of JWT passes for one), `iss`, `aud` (exactly the audience, with no trailing-slash leniency), and `exp` and `nbf` with 60 seconds of clock skew.
- **Keys and discovery are cached.** The discovery document is kept an hour. The keys are kept ten minutes, and a token signed with a key nextidp doesn't know yet makes it fetch them again, at most once a minute, so a rotated key is picked up at once.
- **An opaque token** (one asked for without `resource`) can only be checked by introspection, with the API's own `ClientId` and `ClientSecret`. Each answer is kept a minute at most, so a revoked token is refused within a minute. The token must still name the audience, unless `AcceptOwnTokens` is on and it was issued to this very client. For APIs, prefer JWTs.
- **A token that can't be checked gets a 503**, never a 401 and never a pass. That happens while the keys, the discovery document or the introspection endpoint can't be reached. The error is logged with its code only, never the token.

## An MCP server

An MCP client (Claude, Cursor, VS Code) finds the auth server from the MCP server itself. Its first call gets a 401 naming the server's protected resource metadata, which names the auth server. With the MCP C# SDK:

```csharp
builder.Services.AddNextIdp(builder.Configuration)
    .AddApi(api =>
    {
        api.Audience = "https://mcp.example.com/mcp"; // marked mcp in OAUTH_RESOURCES
        api.ResourceMetadata = new() { Scopes = ["orders:read"], Name = "Orders" };
    });
builder.Services.AddMcpServer().WithHttpTransport().WithTools<OrderTools>();

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapNextIdpResourceMetadata(); // GET /.well-known/oauth-protected-resource/mcp
app.MapMcp("/mcp").RequireScopes("orders:read");
```

The document lists the resource, the issuer as its authorization server, the scopes (never `offline_access`) and the name, and any origin may read it. Every 401 and 403 then says `resource_metadata="<its URL>"`. nextidp's bearer handler writes the challenge itself, so the SDK's `AddMcp` authentication scheme isn't needed.

Each MCP request is checked like any API call, locally against the cached keys, so a tool call costs no round trip to the auth server.

### Calling another API for the person

An MCP server mustn't pass the person's token on: it was issued for the MCP server alone. With token exchange it trades the token for one meant for the API it calls, as the same person. It uses its own client (a confidential one, with `ClientId` and `ClientSecret`), within the policy the auth server has for that client (`tokenExchange` in Next-Identity Server's provisioning file):

```csharp
[McpServerToolType]
public sealed class OrderTools
{
    [McpServerTool(Name = "list_orders")]
    public static async Task<string> ListOrders(IHttpContextAccessor http, INextIdpTokens tokens, CancellationToken ct)
    {
        var caller = http.HttpContext!.GetNextIdpToken()!;
        var token = await tokens.ExchangeAsync(caller.Raw, "https://orders.example.com", ["orders:read"], cancellationToken: ct);
        // call the orders API with `token`, never `caller.Raw`
    }
}
```

Or let an `HttpClient` do it on every request:

```csharp
builder.Services.AddHttpClient("orders", client => client.BaseAddress = new("https://orders.example.com"))
    .AddNextIdpExchangedToken("https://orders.example.com", scopes: ["orders:read"]);
```

Each exchanged token is kept until a minute before it expires, and never past the token it came from. It's kept per token, API and scopes. Calls at the same time share one request, and a refusal isn't kept. An MCP client sends the same token until it expires, so a burst of tool calls costs one exchange. A refusal throws `NextIdpException` with the code `token_exchange_failed`.

## gRPC services

Nothing extra on the server: ASP.NET Core's authentication runs before the gRPC service, so `AddApi()`'s fallback policy covers every service, and `[RequireScopes]` works on a service class or method.

```csharp
builder.Services.AddGrpc();
builder.Services.AddNextIdp(builder.Configuration).AddApi(api => api.Audience = "https://orders.example.com");

app.MapGrpcService<OrdersService>();
app.MapGrpcHealthChecksService().AllowAnonymous(); // Kubernetes' gRPC probes

[RequireScopes("orders:read")]
public class OrdersService : Orders.OrdersBase { ... }
```

A 401, 403 or 503 reaches the client as `Unauthenticated`, `PermissionDenied` or `Unavailable`.

## Calling other APIs

A service that calls another API as itself gets its own tokens, through the client credentials grant. It needs a **machine** client on the auth server, with the scopes it may ask for and the APIs it may call.

```csharp
builder.Services.AddNextIdp(builder.Configuration).AddServiceTokens(); // ClientId, ClientSecret checked at startup

builder.Services.AddHttpClient("orders", client => client.BaseAddress = new("https://orders.example.com"))
    .AddNextIdpServiceToken(scopes: ["orders:read"], resource: "https://orders.example.com");

// Or by hand:
var token = await tokens.GetServiceTokenAsync(["orders:read"], "https://orders.example.com");
```

Tokens are kept until a minute before they expire (half their life, if that's shorter), one per scopes and API. Calls at the same time share one request, and a refusal is never kept. The handler sends the token **only to its API**: to `origins` if given, else the client's `BaseAddress`, else the origin of `resource`. With none of them the app refuses to start. When the API answers 401, the handler drops the token and sends the request once more with a new one, if its body is in memory and can be sent again.

gRPC clients, with `NextIdp.Grpc`:

```csharp
builder.Services.AddGrpcClient<Orders.OrdersClient>(o => o.Address = new("https://orders.example.com"))
    .AddNextIdpServiceTokenCredentials(o => o.Scopes = ["orders:read"]);

// As the person the current request is for:
builder.Services.AddGrpcClient<Billing.BillingClient>(o => o.Address = new("https://billing.example.com"))
    .AddNextIdpExchangedTokenCredentials("https://billing.example.com");
```

Call credentials go over TLS only. `o.AllowInsecureLoopback = true` allows plain HTTP to `localhost`, for development. An `Unauthenticated` reply drops the cached token, so the next call gets a new one. The call itself isn't retried, since a gRPC call may not be safe to repeat.

## Receiving webhooks

Next-Identity Server can tell a service when someone signs up, is disabled or deleted, signs out everywhere, or when an app or a trusted origin changes. An admin adds the webhook on `/admin/webhooks`, for one of the services they made. Each event is a Security Event Token (RFC 8417) posted to its URL (RFC 8935), signed with the server's keys and addressed to that service's client ID, so nextidp checks it with the issuer's keys and no shared secret.

```csharp
builder.Services.AddNextIdp(builder.Configuration).AddWebhooks(); // ClientId checked at startup

app.MapNextIdpWebhook("/identity-events", async (webhook, context) =>
{
    if (webhook.Type == "user.deleted")
    {
        await RemoveCustomerAsync(webhook.Payload.GetProperty("user_id").GetString()!);
    }
});
```

The endpoint is anonymous (a webhook carries no bearer token, so `AddApi()`'s fallback policy doesn't apply to it) and answers 202 unless the handler sets another status. Each webhook is checked: the content type `application/secevent+jwt`, `typ` secevent+jwt, the issuer's signature, `iss`, `aud` the `ClientId`, a `jti`, and `iat` no older than 5 minutes (`maxAge`). `webhook.Type` is `user.created`, `user.updated`, `user.signed_in`, `user.signed_out_everywhere`, `user.disabled`, `user.enabled`, `user.deleted`, `user.credential_changed`, `access.removed`, `client.created`, `client.updated`, `client.disabled`, `client.enabled`, `client.deleted`, `trusted_origin.added`, `trusted_origin.removed`, or `verification` (sent when the webhook is added, and by its Send a test event). `webhook.Payload` holds ids and fixed words, and `email`, `email_verified` and `name` on account events when the webhook includes personal data.

A webhook that doesn't check out gets RFC 8935's 400 with `err` (`WebhookErrors`: `invalid_request`, `invalid_key`, `invalid_issuer`, `invalid_audience`, `authentication_failed`), and the server doesn't send it again, except for `invalid_key`. When the issuer's keys can't be fetched the answer is 503, and when the handler throws 500: the server tries again 15 minutes, 1 hour and 8 hours later. A webhook can arrive twice with the same `Jti`, so keep the ones you've handled for a day if a repeat matters. Events can also arrive out of order, since a retry comes after later events: compare each one's `occurred_at` (in the payload) with the last you handled for that account, and ignore an older one.

Without ASP.NET Core, `IWebhookVerifier.VerifyAsync(contentType, body)` returns the `NextIdpWebhook` or throws `NextIdpException` `invalid_webhook`, whose `WebhookError` is the `err` to answer with.

## The management API

A service with its own client can look Next-Identity Server's accounts up, and ask for an account to be signed out, disabled or enabled. Those requests wait for an admin, who approves or denies them on `/admin/requests`. The server needs `MANAGEMENT_API=true`, and the client needs the management API and its scopes (`management:users.read`, `management:users.manage`) on the admin screen.

```csharp
builder.Services.AddNextIdp(builder.Configuration).AddManagement(); // ClientId, ClientSecret checked at startup

public sealed class Chargebacks(INextIdpManagement accounts)
{
    public async Task<string?> DisableAsync(string email, CancellationToken ct)
    {
        if (await accounts.FindUserByEmailAsync(email, ct) is not { } user)
        {
            return null;
        }

        var request = await accounts.DisableAsync(user.Id, reason: "Chargeback", cancellationToken: ct); // pending
        return request.Id; // check back later with GetRequestAsync(id): approved, denied, expired, failed or pending
    }
}
```

| Method | What it does |
|---|---|
| `FindUserByEmailAsync`, `FindUserByIdAsync` | An account, at once; null when there's none. |
| `SignOutAsync(userId)` | Asks for the account to be signed out everywhere. |
| `DisableAsync(userId, until, reason)` | Asks for the account to be disabled, until a date (within a year) or until enabled. The reason is for the admins; the person never sees it. |
| `EnableAsync(userId)` | Asks for a disabled account to be enabled. Refused with `disabled_by_admin` for an account an admin disabled. |
| `GetRequestAsync(id)` | One of this service's requests as it stands; null when there's none. |
| `ListRequestsAsync(filter)` | This service's requests, newest first, 50 a page. `Since` lists only those decided or expired since then. |

The service's token is asked for per scope, kept, and renewed once if the API refuses it. A refusal is a `NextIdpManagementException` with `Refusal` set to the API's code (`not_found`, `admin_account`, `not_disabled`, `disabled_by_admin`, `too_many_pending`, `insufficient_scope`, ...; see `ManagementRefusals`). No answer is a `NextIdpException` with `management_unavailable`. The API is at `{Issuer}/api/auth/management`; `AddManagement(m => m.Url = "...")` points elsewhere.

### Organizations

For a platform whose customers are companies, `INextIdpManagement.Organizations` (also injectable as `INextIdpOrganizations`) is Next-Identity Server's organization API (`ORGANIZATION_API=true` there). It's for one client only, the one an admin chooses as the platform on the server's Organizations screen; any other, or any before one is chosen, is refused with `not_the_platform`. The platform creates organizations under its own ids, proves their email domains with DNS records, and acts on the accounts at those domains **at once**, without an admin's approval. Accounts elsewhere, and admins', read as none.

```csharp
public sealed class Customers(INextIdpOrganizations organizations)
{
    public async Task OnboardAsync(string orgId, string actingUser, CancellationToken ct)
    {
        var acme = await organizations.CreateAsync(new NewOrganization { Id = orgId, Name = "Acme", Domains = ["acme.com"] }, actingUser, ct);
        // acme.Domains[0].RecordName, RecordValue: the TXT record the customer publishes; then:
        var check = await organizations.VerifyDomainsAsync(acme.Id, actingUser, ct); // check.Missing is empty once it's there
    }

    public async Task OffboardAsync(string orgId, string email, string actingUser, CancellationToken ct)
    {
        if (await organizations.FindAccountByEmailAsync(orgId, email, ct) is { } person)
        {
            await organizations.DisableAsync(orgId, person.Id, reason: "Left the company", actingUser: actingUser, cancellationToken: ct);
        }
    }
}
```

| Method | Scope | What it does |
|---|---|---|
| `CreateAsync(organization)` | `organizations:manage` | Creates one under the platform's id; each domain comes back with its record. |
| `GetAsync(id)` | `organizations:manage` | The organization; null when there's none. |
| `RenameAsync(id, name)`, `SetDomainsAsync(id, domains)` | `organizations:manage` | Changes it; verified domains it keeps stay verified. |
| `VerifyDomainsAsync(id)` | `organizations:manage` | Looks for each record now: the organization, and the domains still `Missing`. |
| `UpdateSettingsAsync(id, new OrganizationSettings { RequireSso = true, RequireTwoFactor = true })` | `organizations:manage` | The organization; with `RequireSso`, its managed accounts must use its company sign-in once that's on; with `RequireTwoFactor`, they must set up two-factor unless they sign in through it. |
| `CreateSetupLinkAsync(id)`, `CreateSetupLinkAsync(id, directorySync)` | `organizations:manage` (and `organizations:directory` with `directorySync`) | A `SetupLink` (`Url`, `ExpiresAt`): single use, valid 24 hours, for the organization's admin to set up its company sign-in, and directory sync with `directorySync: true`. |
| `EndSetupLinksAsync(id)` | `organizations:manage` | How many were live: ends every setup link the organization was given, and the setup sessions they started. |
| `DeleteAsync(id)` | `organizations:manage` | Deletes it, with its company sign-in; false when there was none. |
| `ListAccountsAsync(id, page)` | `organizations:accounts` | The accounts it manages, 50 a page. |
| `FindAccountByEmailAsync`, `FindAccountByIdAsync` | `organizations:accounts` | An account it manages; null when there's none such. |
| `SignOutAsync(id, userId)` | `organizations:accounts` | Signs the account out everywhere. |
| `DisableAsync(id, userId, until, reason)` | `organizations:accounts` | Disables it, until a date within a year or until enabled. |
| `EnableAsync(id, userId)` | `organizations:accounts` | Enables it; only a disable this organization made (`disabled_elsewhere` otherwise). |
| `ResetTwoFactorAsync(id, userId)` | `organizations:accounts` | Turns its two-factor off, removes its passkeys and signs it out everywhere. |
| `ListGroupsAsync(id, page)` | `organizations:accounts` | The groups its directory pushed over SCIM, by name, 50 a page: each a `DirectoryGroup` (`Name`, `ExternalId`, how many `Members` the directory pushed). |
| `ListGroupMembersAsync(id, groupId, page)` | `organizations:accounts` | The group and its managed members; null for no such group. |
| `ListAccountGroupsAsync(id, userId)` | `organizations:accounts` | The groups a managed account is in; null when there's none such. |
| `GetDirectoryAsync(id)` | `organizations:directory` | `DirectorySync`: the `Url` for its identity provider and the `Token` in force (never the token); null when directory sync is off on the server. |
| `CreateDirectoryTokenAsync(id)` | `organizations:directory` | A new `DirectoryToken`, shown once; the one before stops at once. |
| `RevokeDirectoryTokenAsync(id)` | `organizations:directory` | Revokes it; false when there was none. |

Every change takes `actingUser`, the platform's user who asked (at most 200 characters, no line breaks), sent as `X-Acting-User`; the server records it and trusts it for nothing. Refusals are `NextIdpManagementException`s as above, with `not_the_platform`, `exists`, `domain_taken` and `disabled_elsewhere` among their codes (`ManagementRefusals`). The scopes are `OrganizationScopes.Manage`, `OrganizationScopes.Accounts` and `OrganizationScopes.Directory`.

## Settings

Each setting is read from the `NextIdp` configuration section, else the environment variable beside it. They're checked at startup, and one error names every problem.

| Setting | Variable | What it is |
|---|---|---|
| `Issuer` | `IDP_ISSUER` | The auth server, also the OpenID issuer: `https://auth.example.com`. `http://` only on this machine (`localhost`, `*.localhost`), unless `AllowHttp`. |
| `Audience` | `IDP_AUDIENCE` | APIs: this API's URI, exactly as the auth server lists it. Every token must name it. Never taken from `Resource`. |
| `ClientId`, `ClientSecret` | `IDP_CLIENT_ID`, `IDP_CLIENT_SECRET` | This app's, API's or service's client: for sign-in, introspection, service tokens and token exchange. Sign-in without a secret is a public client's. |
| `AppUrl` | `IDP_APP_URL` | Sign-in: this app's origin, `https://app.example.com`. The redirect URI, the post-logout address and the sign-out form check come from it, never from the request's Host header. |
| `Scopes` | `IDP_SCOPES` | Sign-in: the scopes asked for, separated by spaces in the variable. Default `openid profile email offline_access`; `offline_access` gets a refresh token. |
| `Resource` | `IDP_RESOURCE` | The API a service token is for when a call names none. |
| `AcceptOwnTokens` | `IDP_ACCEPT_OWN_TOKENS` | Also accept an opaque token issued to this very client that doesn't name the audience. Default false. |
| `ResourceMetadata` | `IDP_RESOURCE_METADATA` | Publish the protected resource metadata: `true`, or `{ Scopes, Name }`. The audience must be an http(s) URL. |
| `AllowHttp` | `IDP_ALLOW_HTTP` | Allow an `http://` issuer that isn't on this machine. Default false. |

Sign-in has its own options, set in `AddSignIn(signIn => …)`:

| Option | Default | |
|---|---|---|
| `BasePath` | `/auth` | Where the routes live. |
| `AfterSignIn` | `/` | Where a sign-in lands without a `returnTo`. |
| `AfterSignOut` | `/` | Where sign-out lands: also the post-logout redirect URI. |
| `ErrorPath` | `/` | Where a failed sign-in lands, with `?error=<code>`. |
| `SignOutOfIdp` | `false` | Sign out of the auth server too, unless the form says `signOutOfIdp=false`. |
| `ReauthenticateAfterSignOut` | `false` | After a sign-out, the next sign-in asks for the password again (`prompt=login`), unless its link says `reauthenticate=false`. A cookie on `BasePath` marks it for 30 days (`__Secure-nextidp.signed-out` on https). |
| `Userinfo` | `false` | Fill the email, name and picture from userinfo. |
| `PushedAuthorization` | `Auto` | `Off`, `Auto` or `Required`. |
| `SessionMaxAge` | 7 days | Renewed at every refresh. |
| `CookiePrefix` | `nextidp` | The session cookie is `__Host-nextidp.session` on https. |

Every request to the auth server goes through the `NextIdp` named `HttpClient` (10 second timeout), so you can add your own handlers to it with `services.AddHttpClient(NextIdpDefaults.HttpClientName)`.

## Errors

Every error is a `NextIdpException` with a `Code`, the same codes as the npm and Python packages: `misconfigured`, `discovery_failed`, `missing_token`, `invalid_token`, `insufficient_scope`, `service_token_failed`, `token_exchange_failed`, `pushed_authorization_failed`, `invalid_webhook` (with RFC 8935's `WebhookError`), `management_refused` (a `NextIdpManagementException`) and `management_unavailable`. A session's refresh that fails, userinfo that fails, and a back-channel logout token that doesn't check out are logged as `refresh_failed`, `userinfo_failed` and `invalid_logout_token`. Its message never holds a token, a secret or a claim.

## Telemetry

An `ActivitySource` and a `Meter` named `NextIdp`. `nextidp.token.checks` counts token checks by outcome, `nextidp.token.requests` counts service and exchanged tokens asked for, by kind and outcome, and `nextidp.session.refreshes` counts sessions refreshed, by outcome. OpenTelemetry picks them up with `AddSource("NextIdp")` and `AddMeter("NextIdp")`. Their tags are fixed words: `ok` or an error code, never a token, a subject or a scope.

## Cookies and other languages

The packages for other languages share their cookie format, so a Node app and a Python app can share sessions. This one doesn't: ASP.NET Core's cookie is a Data Protection ticket, and nextidp uses ASP.NET Core's own cookie handler rather than replacing it. Each app has its own cookie under its own name, so this rarely matters. The store keys are the npm package's, but the sessions stored under them are tickets, not the other packages' records. Access tokens, service tokens, back-channel logout and the management API work the same in every language.

## Development

```sh
dotnet build             # warnings are errors
dotnet test              # on .NET 10 and .NET 11
dotnet format --verify-no-changes
dotnet publish test/NextIdp.AotCheck -c Release -f net10.0 -r linux-x64   # Native AOT, with no warnings
```

The tests run real ASP.NET Core, gRPC and MCP servers in memory (sign-in through a small cookie-keeping browser) against a fake auth server (`test/NextIdp.Tests/FakeIssuer.cs`). `test/NextIdp.Tests/Vectors/jose-ed25519.json` holds Ed25519 tokens signed by jose, the auth server's JOSE library; `make-jose-vectors.mjs` beside it writes them again.
