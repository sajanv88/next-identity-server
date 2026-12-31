import type { TableOfContentsItem } from "@nuvui/react";
import { repo } from "@/content/site";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink, GuideLink } from "../content/content";
import { Step, Steps } from "../steps/steps";

const NUGET = "https://www.nuget.org/packages/NextIdp.AspNetCore";
const README = repo("tree/main/packages/nextidp-dotnet#readme");

/** The page's headings, in order. */
export const dotnetContents: TableOfContentsItem[] = [
  { id: "dotnet-sign-in", title: "Sign people in" },
  { id: "dotnet-links", title: "Sign-in links", depth: 2 },
  { id: "dotnet-replicas", title: "More than one replica", depth: 2 },
  { id: "dotnet-store", title: "Sessions in a store" },
  { id: "dotnet-user-token", title: "Call an API as the person" },
  { id: "dotnet-api", title: "Protect an API" },
  { id: "dotnet-scopes", title: "Scopes", depth: 2 },
  { id: "dotnet-grpc", title: "gRPC services", depth: 2 },
  { id: "dotnet-mcp", title: "An MCP server" },
  { id: "dotnet-service", title: "Call an API as a service" },
  { id: "dotnet-management", title: "The management API" },
  { id: "dotnet-webhooks", title: "Webhooks" },
];

export function DotnetGuide() {
  return (
    <>
      <Section id="dotnet-sign-in" title="Sign people in">
        <p className="article__text">
          <a href={NUGET}>nextidp for .NET</a> builds on ASP.NET Core's own cookie and OpenID
          Connect handlers, so <C>[Authorize]</C>, <C>RequireAuthorization()</C>, policies, Minimal
          APIs, controllers, Razor Pages and Blazor all work with it. nextidp adds what the handlers
          leave out: pushed sign-ins, tokens refreshed before they expire, userinfo, sign-out of the
          auth server too, and the ID token checked against its own key cache, Ed25519 included. It
          targets .NET 10 and 11. The{" "}
          <a href={repo("tree/main/apps/example-dotnet")}>example .NET app</a> is a whole Razor
          Pages one.
        </p>
        <DataTable
          caption="The three packages"
          head={["Package", "For"]}
          rows={[
            [
              <C key="p">NextIdp</C>,
              "The core, without ASP.NET Core: token checks, service tokens, token exchange, HttpClient handlers, the management client. Native AOT works.",
            ],
            [
              <C key="p">NextIdp.AspNetCore</C>,
              "Web apps' sign-in and session; APIs', gRPC services' and MCP servers' bearer tokens.",
            ],
            [<C key="p">NextIdp.Grpc</C>, "gRPC clients: service and exchanged tokens."],
          ]}
        />
        <Steps>
          <Step title="Install it and register the app">
            <Code
              language="sh"
              title="Terminal"
              label="Installing nextidp for .NET"
              code="dotnet add package NextIdp.AspNetCore"
            />
            <p className="article__text">
              In OIDC clients, register the app with the redirect URI{" "}
              <C>https://app.example.com/auth/callback</C>, and <C>https://app.example.com/</C> as
              its post-logout redirect URI to sign out of the auth server too (
              <GuideLink id="register-app">Register an app</GuideLink>).
            </p>
          </Step>
          <Step title="Give it its settings">
            <Code
              language="json"
              title="appsettings.json"
              label="nextidp's settings"
              code={`{
  "NextIdp": {
    "Issuer": "https://auth.example.com",
    "ClientId": "your-client-id",
    "AppUrl": "https://app.example.com"
  }
}`}
            />
            <p className="article__text">
              Keep the secret out of the file: <C>NextIdp__ClientSecret</C> or{" "}
              <C>IDP_CLIENT_SECRET</C> in the environment, or user secrets in development. Each
              setting falls back to its <C>IDP_*</C> variable, and all of them are checked at
              startup.
            </p>
          </Step>
          <Step title="Add sign-in and its routes">
            <Code
              language="csharp"
              title="Program.cs"
              label="Signing people in to an ASP.NET Core app"
              code={`var builder = WebApplication.CreateBuilder(args);

builder.Services.AddNextIdp(builder.Configuration)
    .AddSignIn(signIn => signIn.Userinfo = true); // the email and the name from userinfo

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapNextIdp(); // /auth/login, /auth/callback, /auth/logout

app.MapGet("/orders", () => "…").RequireAuthorization();
app.Run();`}
            />
          </Step>
          <Step title="Read the session">
            <Code
              language="csharp"
              title="Anywhere with an HttpContext"
              label="Using the session"
              code={`var session = await HttpContext.GetNextIdpSessionAsync(); // null when signed out
// session.Subject, Email, EmailVerified, Name, Picture, AccessToken, User (the ClaimsPrincipal)`}
            />
            <p className="article__text">
              A page that needs a session sends a signed-out visitor to sign in; a form post or a
              fetch gets a 401. A minute before the access token expires, the next request refreshes
              it, one refresh per refresh token however many requests arrive together.
            </p>
          </Step>
        </Steps>

        <Subheading id="dotnet-links">Sign-in links, and signing out</Subheading>
        <Code
          language="html"
          title="A Razor page"
          label="Sign-in links and the sign-out form"
          code={`<a href="/auth/login?returnTo=/orders">Sign in</a>
<a href="/auth/login?ui_locales=nl">Inloggen</a>

<form method="post" action="/auth/logout">
  <button>Sign out</button>
  <button name="signOutOfIdp" value="true">Sign out of the auth server too</button>
</form>`}
        />
        <p className="article__text">
          The routes, the codes a failed sign-in lands with (on <C>ErrorPath?error=</C>), and what{" "}
          <C>ui_locales</C> and <C>login_hint</C> do are the same in every language:{" "}
          <GuideLink id="nextidp-routes">Its routes, and when a sign-in fails</GuideLink>. An
          organization's sign-in (<C>/auth/login?organization=…</C>) and invitations (
          <C>prompt=create</C>) are on{" "}
          <DocsLink page="organizations" id="org-sign-in">
            Organizations
          </DocsLink>
          . Sign-ins are pushed first when the server offers it (<C>PushedAuthorization</C> is{" "}
          <C>Auto</C>; <GuideLink id="par">PAR</GuideLink>), and a push that fails answers 503,
          never an ordinary sign-in.
        </p>

        <Subheading id="dotnet-replicas">More than one replica</Subheading>
        <p className="article__text">
          The session cookie is protected with ASP.NET Core's Data Protection keys, which each
          machine keeps for itself by default. With two pods, a person signed in on one is signed
          out on the next, so share the key ring: <C>PersistKeysToStackExchangeRedis</C>, a mounted
          volume, or blob storage. nextidp logs a warning at startup when the keys aren't shared
          outside Development.
        </p>
      </Section>

      <Section id="dotnet-store" title="Sessions in a store, and back-channel logout">
        <p className="article__text">
          By default the whole session is in the cookie. With a store it's kept in the app's{" "}
          <C>IDistributedCache</C> (Redis, SQL Server, Postgres, or memory for one instance), the
          cookie holds only its key, and <C>POST /auth/backchannel-logout</C> lets the auth server
          end it (<GuideLink id="nextidp-store">Sessions in a store</GuideLink>).
        </p>
        <Code
          language="csharp"
          title="Program.cs"
          label="Sessions in Redis"
          code={`builder.Services.AddStackExchangeRedisCache(redis => redis.Configuration = builder.Configuration["Redis"]);
builder.Services.AddNextIdp(builder.Configuration)
    .AddSignIn()
    .AddDistributedSessionStore();`}
        />
        <p className="article__text">
          Each session is protected with Data Protection before it's stored, so a copy of the cache
          holds no readable token. When two replicas refresh the same session at once and one is
          refused, nextidp reads the store again before ending it, and keeps the newer tokens the
          other replica stored.
        </p>
      </Section>

      <Section id="dotnet-user-token" title="Call an API as the person">
        <p className="article__text">
          <C>AddNextIdpUserToken()</C> puts the signed-in person's access token, refreshed first if
          it was due, on an <C>HttpClient</C>'s requests to its API only. Set <C>Resource</C> (
          <C>IDP_RESOURCE</C>) to that API's URI, so the token is a JWT it can check.
        </p>
        <Code
          language="csharp"
          title="Program.cs"
          label="Calling an API as the person"
          code={`builder.Services.AddHttpClient("orders", client => client.BaseAddress = new("https://orders.example.com"))
    .AddNextIdpUserToken();`}
        />
      </Section>

      <Section id="dotnet-api" title="Protect an API">
        <p className="article__text">
          <C>AddApi()</C> adds the bearer handler, and then{" "}
          <strong>every endpoint needs a token</strong> unless it's marked <C>AllowAnonymous()</C>,
          so an endpoint someone forgot to protect is refused, not open. How tokens are checked, and
          how long a revoked one still works, is the same in every language (
          <GuideLink id="nextidp-api">How APIs check tokens</GuideLink>).
        </p>
        <Code
          language="csharp"
          title="Program.cs"
          label="Protecting an API"
          code={`builder.Services.AddNextIdp(builder.Configuration)                // the NextIdp section, else IDP_*
    .AddApi(api => api.Audience = "https://orders.example.com"); // exactly as in OAUTH_RESOURCES

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/orders", (HttpContext context) => ListOrders(context.GetNextIdpToken()!.Subject))
   .RequireScopes("orders:read");
app.MapGet("/health", () => "ok").AllowAnonymous();`}
        />

        <Subheading id="dotnet-scopes">Scopes</Subheading>
        <p className="article__text">
          <C>RequireScopes</C> works on endpoints and route groups, and <C>[RequireScopes]</C> on
          controllers and actions. Every scope named is needed: a group's and an endpoint's add up.
          A missing token is a 401, a missing scope a 403 with <C>insufficient_scope</C>, each
          naming the scopes the route needs, and a token that can't be checked is a 503, never a
          pass.
        </p>
        <Code
          language="csharp"
          title="Groups and controllers"
          label="Scopes on groups and controllers"
          code={`var orders = app.MapGroup("/orders").RequireScopes("orders:read");
orders.MapPost("/", CreateOrder).RequireScopes("orders:write"); // needs both

[ApiController, Route("invoices"), RequireScopes("invoices:read")]
public class InvoicesController : ControllerBase { ... }`}
        />

        <Subheading id="dotnet-grpc">gRPC services</Subheading>
        <p className="article__text">
          Nothing extra on the server: <C>AddApi()</C> covers every service, and{" "}
          <C>[RequireScopes]</C> works on a service class or method. A 401, 403 or 503 reaches the
          client as <C>Unauthenticated</C>, <C>PermissionDenied</C> or <C>Unavailable</C>.
        </p>
        <Code
          language="csharp"
          title="Program.cs"
          label="Protecting a gRPC service"
          code={`builder.Services.AddGrpc();
builder.Services.AddNextIdp(builder.Configuration).AddApi(api => api.Audience = "https://orders.example.com");

app.MapGrpcService<OrdersService>();
app.MapGrpcHealthChecksService().AllowAnonymous(); // Kubernetes' gRPC probes

[RequireScopes("orders:read")]
public class OrdersService : Orders.OrdersBase { ... }`}
        />
      </Section>

      <Section id="dotnet-mcp" title="An MCP server">
        <p className="article__text">
          With <C>ResourceMetadata</C> set, the server publishes its protected resource metadata,
          and every 401 names it, so MCP clients find the auth server. It works with the MCP C# SDK,
          whose own <C>AddMcp</C> authentication scheme isn't needed. Its tools call other APIs with
          token exchange, never with the person's own token (
          <GuideLink id="nextidp-mcp">MCP servers</GuideLink>).
        </p>
        <Code
          language="csharp"
          title="Program.cs"
          label="An MCP server with the MCP C# SDK"
          code={`builder.Services.AddNextIdp(builder.Configuration)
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
app.MapMcp("/mcp").RequireScopes("orders:read");`}
        />
        <Code
          language="csharp"
          title="OrderTools.cs"
          label="A tool that calls another API as the person"
          code={`[McpServerToolType]
public sealed class OrderTools
{
    [McpServerTool(Name = "list_orders")]
    public static async Task<string> ListOrders(IHttpContextAccessor http, INextIdpTokens tokens, CancellationToken ct)
    {
        var caller = http.HttpContext!.GetNextIdpToken()!;
        var token = await tokens.ExchangeAsync(caller.Raw, "https://orders.example.com", ["orders:read"], cancellationToken: ct);
        // call the orders API with \`token\`, never \`caller.Raw\`
    }
}

// Or on every request of an HttpClient:
builder.Services.AddHttpClient("orders", client => client.BaseAddress = new("https://orders.example.com"))
    .AddNextIdpExchangedToken("https://orders.example.com", scopes: ["orders:read"]);`}
        />
      </Section>

      <Section id="dotnet-service" title="Call an API as a service">
        <p className="article__text">
          A service with a <strong>machine</strong> client gets tokens of its own, kept until a
          minute before they expire, per scopes and API. The handler sends them to its API only, and
          gets a new one when it answers 401.
        </p>
        <Code
          language="csharp"
          title="Program.cs"
          label="Calling an API as a service"
          code={`builder.Services.AddNextIdp(builder.Configuration).AddServiceTokens(); // ClientId, ClientSecret

builder.Services.AddHttpClient("orders", client => client.BaseAddress = new("https://orders.example.com"))
    .AddNextIdpServiceToken(scopes: ["orders:read"], resource: "https://orders.example.com");

// gRPC clients, with NextIdp.Grpc:
builder.Services.AddGrpcClient<Orders.OrdersClient>(o => o.Address = new("https://orders.example.com"))
    .AddNextIdpServiceTokenCredentials(o => o.Scopes = ["orders:read"]);`}
        />
      </Section>

      <Section id="dotnet-management" title="The management API">
        <p className="article__text">
          A service that manages accounts from its own screens looks people up, and asks for them to
          be signed out, disabled or enabled. Nothing it asks for happens until an admin approves it
          (<GuideLink id="security-management">Services that manage accounts</GuideLink>). It needs{" "}
          <C>MANAGEMENT_API=true</C> on the server, and a confidential client with the management
          API and its scopes.
        </p>
        <Code
          language="csharp"
          title="Chargebacks.cs"
          label="The management API's client"
          code={`builder.Services.AddNextIdp(builder.Configuration).AddManagement();

public sealed class Chargebacks(INextIdpManagement accounts)
{
    public async Task<string?> DisableAsync(string email, CancellationToken ct)
    {
        if (await accounts.FindUserByEmailAsync(email, ct) is not { } user)
        {
            return null;
        }

        var request = await accounts.DisableAsync(user.Id, reason: "Chargeback", cancellationToken: ct);
        return request.Id; // later, GetRequestAsync(id): approved, denied, expired, failed or pending
    }
}`}
        />
        <DataTable
          caption="The management client's methods"
          head={["Method", "What it does"]}
          rows={[
            [<C key="c">FindUserByEmailAsync</C>, "An account, at once, or null"],
            [<C key="c">SignOutAsync(userId)</C>, "Asks for a sign-out everywhere"],
            [<C key="c">DisableAsync(userId, until, reason)</C>, "Asks for a disable"],
            [<C key="c">EnableAsync(userId)</C>, "Asks for an enable"],
            [<C key="c">GetRequestAsync(id)</C>, "One request as it stands"],
            [<C key="c">ListRequestsAsync(filter)</C>, "This service's requests, 50 a page"],
          ]}
        />
        <p className="article__text">
          For a platform with company customers, <C>INextIdpOrganizations</C> is the organization
          API, its directory sync included:
          <DocsLink page="organizations" id="org-nextidp">
            Organizations
          </DocsLink>
          . The <a href={README}>README</a> lists every setting and option.
        </p>
      </Section>

      <Section id="dotnet-webhooks" title="Webhooks">
        <p className="article__text">
          <C>AddWebhooks()</C> on the builder (the <C>ClientId</C> is checked at startup), then{" "}
          <C>app.MapNextIdpWebhook(&quot;/identity-events&quot;, handler)</C>: an anonymous
          endpoint, so <C>AddApi()</C>&apos;s fallback policy leaves it alone, that answers 202.
          Without ASP.NET Core, <C>IWebhookVerifier.VerifyAsync(contentType, body)</C> checks one.
        </p>
        <p className="article__text">
          The events, what each carries, and the answers and retries are on
          <DocsLink page="webhooks">Webhooks</DocsLink>.
        </p>
      </Section>
    </>
  );
}
