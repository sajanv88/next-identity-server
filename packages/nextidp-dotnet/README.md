# nextidp for .NET

OAuth for ASP.NET Core APIs, gRPC services, MCP servers and background services, against [Next-Identity Server](https://github.com/sajanv88/next-identity-server) or any OpenID provider. It's the .NET side of [`nextidp` on npm](https://www.npmjs.com/package/nextidp) and [on PyPI](https://pypi.org/project/nextidp/), with the same settings and the same behaviour:

- **Access token checks.** A JWT is checked locally against the issuer's keys (RS256, PS256, ES256 or Ed25519), and an opaque token by introspection. Then its scopes are checked, with RFC 6750's 401 and 403 challenges. A token that can't be checked gets a 503, never a pass.
- **Protected resource metadata** (RFC 9728), so MCP clients find the auth server on their own.
- **Token exchange** (RFC 8693), so an MCP server or an API calls the next API as the person instead of passing their token on.
- **Service tokens** (client credentials), cached, and sent by an `HttpClient` or gRPC client to your API only.

It builds on ASP.NET Core's own authentication and authorization, so `[Authorize]`, `RequireAuthorization()`, policies, Minimal APIs, controllers and gRPC services all work with it. Sign-in for web apps (cookies and OpenID Connect) comes in a later version.

| Package | For |
|---|---|
| `NextIdp` | The core, without ASP.NET Core: token checks, service tokens, token exchange, `HttpClient` handlers. For worker services and console apps. |
| `NextIdp.AspNetCore` | APIs, gRPC services and MCP servers: the bearer handler, scopes, challenges, the metadata endpoint. |
| `NextIdp.Grpc` | gRPC clients: service tokens and exchanged tokens as call credentials. |

They target .NET 10 and .NET 11, and `NextIdp` works with Native AOT.

```sh
dotnet add package NextIdp.AspNetCore
```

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

## Settings

Each setting is read from the `NextIdp` configuration section, else the environment variable beside it. They're checked at startup, and one error names every problem.

| Setting | Variable | What it is |
|---|---|---|
| `Issuer` | `IDP_ISSUER` | The auth server, also the OpenID issuer: `https://auth.example.com`. `http://` only on this machine (`localhost`, `*.localhost`), unless `AllowHttp`. |
| `Audience` | `IDP_AUDIENCE` | APIs: this API's URI, exactly as the auth server lists it. Every token must name it. Never taken from `Resource`. |
| `ClientId`, `ClientSecret` | `IDP_CLIENT_ID`, `IDP_CLIENT_SECRET` | This API's or service's client: for introspection, service tokens and token exchange. |
| `Resource` | `IDP_RESOURCE` | The API a service token is for when a call names none. |
| `AcceptOwnTokens` | `IDP_ACCEPT_OWN_TOKENS` | Also accept an opaque token issued to this very client that doesn't name the audience. Default false. |
| `ResourceMetadata` | `IDP_RESOURCE_METADATA` | Publish the protected resource metadata: `true`, or `{ Scopes, Name }`. The audience must be an http(s) URL. |
| `AllowHttp` | `IDP_ALLOW_HTTP` | Allow an `http://` issuer that isn't on this machine. Default false. |

Every request to the auth server goes through the `NextIdp` named `HttpClient` (10 second timeout), so you can add your own handlers to it with `services.AddHttpClient(NextIdpDefaults.HttpClientName)`.

## Errors

Every error is a `NextIdpException` with a `Code`, the same codes as the npm and Python packages: `misconfigured`, `discovery_failed`, `missing_token`, `invalid_token`, `insufficient_scope`, `service_token_failed` and `token_exchange_failed`. Its message never holds a token, a secret or a claim.

## Telemetry

An `ActivitySource` and a `Meter` named `NextIdp`. `nextidp.token.checks` counts token checks by outcome, and `nextidp.token.requests` counts service and exchanged tokens asked for, by kind and outcome. OpenTelemetry picks them up with `AddSource("NextIdp")` and `AddMeter("NextIdp")`. Their tags are fixed words: `ok` or an error code, never a token, a subject or a scope.

## Cookies and other languages

The packages for other languages share their cookie format, so a Node app and a Python app can share sessions. This one won't, when sign-in comes: ASP.NET Core's cookie is a Data Protection ticket, and nextidp uses ASP.NET Core's own cookie handler rather than replacing it. Access tokens, service tokens and back-channel logout work the same in every language.

## Development

```sh
dotnet build             # warnings are errors
dotnet test              # on .NET 10 and .NET 11
dotnet format --verify-no-changes
dotnet publish test/NextIdp.AotCheck -c Release -f net10.0 -r linux-x64   # Native AOT, with no warnings
```

The tests run real ASP.NET Core, gRPC and MCP servers in memory against a fake auth server (`test/NextIdp.Tests/FakeIssuer.cs`). `test/NextIdp.Tests/Vectors/jose-ed25519.json` holds Ed25519 tokens signed by jose, the auth server's JOSE library; `make-jose-vectors.mjs` beside it writes them again.
