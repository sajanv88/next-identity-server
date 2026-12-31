import type { TableOfContentsItem } from "@nuvui/react";
import { repo } from "@/content/site";
import { Code } from "../../code/code";
import { Section, Subheading } from "../article/article";
import { C, DataTable, DocsLink, GuideLink } from "../content/content";
import { Step, Steps } from "../steps/steps";

const MODULE = "github.com/sajanv88/next-identity-server/packages/nextidp-go";
const PKG_GO_DEV = `https://pkg.go.dev/${MODULE}`;
const README = repo("tree/main/packages/nextidp-go#readme");

/** The page's headings, in order. */
export const goContents: TableOfContentsItem[] = [
  { id: "go-sign-in", title: "Sign people in" },
  { id: "go-chi", title: "chi and net/http", depth: 2 },
  { id: "go-fiber", title: "Fiber v3", depth: 2 },
  { id: "go-links", title: "Sign-in links", depth: 2 },
  { id: "go-store", title: "Sessions in a store" },
  { id: "go-api", title: "Protect an API" },
  { id: "go-grpc", title: "gRPC services", depth: 2 },
  { id: "go-mcp", title: "An MCP server" },
  { id: "go-service", title: "Call an API as a service" },
  { id: "go-management", title: "The management API" },
  { id: "go-webhooks", title: "Webhooks" },
];

export function GoGuide() {
  return (
    <>
      <Section id="go-sign-in" title="Sign people in">
        <p className="article__text">
          <a href={PKG_GO_DEV}>nextidp for Go</a> is one module for Go 1.26 or later, on{" "}
          <C>net/http</C>, so it works in chi, <C>http.ServeMux</C> and gorilla/mux, with its own
          layers for Fiber v3, gRPC and the MCP Go SDK. It has the npm package's <C>IDP_*</C>{" "}
          settings, routes, cookies and store records, so a Go app shares sessions with a Node or
          Python app that has the same client ID. An app that doesn't import the Fiber or gRPC layer
          never compiles either. The <a href={repo("tree/main/apps/example-go")}>example Go apps</a>{" "}
          are a chi app and a Fiber app over the same pages.
        </p>
        <DataTable
          caption="The module's packages"
          head={["Package", "For"]}
          rows={[
            [
              <C key="p">nextidp</C>,
              "The core, on net/http: sign-in, sessions, token checks, service tokens, token exchange",
            ],
            [<C key="p">nextidp/fiberidp</C>, "Fiber v3, on Fiber's own context: sign-in and APIs"],
            [<C key="p">nextidp/grpcidp</C>, "gRPC servers (scopes per method) and clients"],
            [<C key="p">nextidp/mcpidp</C>, "MCP servers on the MCP Go SDK"],
            [<C key="p">nextidp/redisstore</C>, "Sessions in Redis, over any go-redis v9 client"],
            [<C key="p">nextidp/management</C>, "The management API and the organization API"],
          ]}
        />
        <Steps>
          <Step title="Install it and register the app">
            <Code
              language="sh"
              title="Terminal"
              label="Installing nextidp for Go"
              code={`go get ${MODULE}`}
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
              language="dotenv"
              title=".env"
              label="nextidp's settings"
              code={`IDP_ISSUER=https://auth.example.com
IDP_CLIENT_ID=your-client-id
# Confidential clients only
IDP_CLIENT_SECRET=
IDP_APP_URL=https://app.example.com
# At least 32 characters: openssl rand -base64 32. Comma-separated to rotate.
IDP_SECRET=`}
            />
            <p className="article__text">
              <C>nextidp.ConfigFromEnv()</C> reads them, or fill a <C>nextidp.Config</C> yourself.{" "}
              <C>nextidp.New</C> checks them and returns one error naming everything wrong, and
              makes no request, so starting never needs the auth server. An <C>http://</C> issuer
              needs a loopback host, or <C>AllowHTTP</C>.
            </p>
          </Step>
        </Steps>

        <Subheading id="go-chi">chi and net/http</Subheading>
        <Code
          language="go"
          title="main.go"
          label="Signing people in to a chi app"
          code={`idp, err := nextidp.New(nextidp.ConfigFromEnv())
if err != nil {
	log.Fatal(err) // names every setting that's wrong
}

r := chi.NewRouter()
r.Use(idp.Middleware)          // reads each request's session, refreshing it when due
r.Mount("/auth", idp.Routes()) // /auth/login, /auth/callback, /auth/logout
r.With(idp.RequireSession).Get("/dashboard", func(w http.ResponseWriter, r *http.Request) {
	session := nextidp.SessionFrom(r.Context())
	fmt.Fprintf(w, "Hello, %s", session.User.Name)
})`}
        />
        <p className="article__text">
          On an <C>http.ServeMux</C>: <C>mux.Handle("/auth/", idp.Routes())</C>, and serve{" "}
          <C>idp.Middleware(mux)</C>. <C>Routes</C> reads the whole path, so never put it behind{" "}
          <C>http.StripPrefix</C>.
        </p>

        <Subheading id="go-fiber">Fiber v3</Subheading>
        <Code
          language="go"
          title="main.go"
          label="Signing people in to a Fiber app"
          code={`app := fiber.New(fiber.Config{ReadBufferSize: fiberidp.MinReadBufferSize})
app.Use(fiberidp.Middleware(idp)) // answers /auth/*, reads and refreshes the session
app.Get("/dashboard", fiberidp.RequireSession(idp), func(c fiber.Ctx) error {
	return c.SendString("Hello, " + fiberidp.SessionFrom(c).User.Name)
})`}
        />
        <p className="article__text">
          A session split across cookies makes a Cookie header past Fiber's default of 8 KB, so give
          it <C>fiberidp.MinReadBufferSize</C> (16 KB). The session is also in <C>c.Context()</C>,
          so <C>nextidp.SessionFrom(c.Context())</C> works in code shared with a chi app.
        </p>

        <Subheading id="go-links">Sign-in links, and signing out</Subheading>
        <Code
          language="go"
          title="A handler"
          label="Sign-in links"
          code={`signIn := idp.SignInPath("/orders")                   // /auth/login?returnTo=%2Forders
inDutch := idp.SignInPath("/", nextidp.UILocales("nl"), nextidp.LoginHint(email))
invite := idp.SignInPath("/", nextidp.Prompt("create"), nextidp.Organization(orgID))`}
        />
        <Code
          language="html"
          title="A template"
          label="The sign-out form"
          code={`<form method="post" action="/auth/logout">
  <button>Sign out</button>
  <button name="signOutOfIdp" value="true">Sign out of the auth server too</button>
</form>`}
        />
        <p className="article__text">
          The routes, the codes a failed sign-in lands with, and what <C>ui_locales</C> and{" "}
          <C>login_hint</C> do are the same in every language:{" "}
          <GuideLink id="nextidp-routes">Its routes, and when a sign-in fails</GuideLink>. An
          organization's sign-in and invitations are on{" "}
          <DocsLink page="organizations" id="org-sign-in">
            Organizations
          </DocsLink>
          .
        </p>
      </Section>

      <Section id="go-store" title="Sessions in a store, and back-channel logout">
        <p className="article__text">
          Sessions live in their encrypted cookie by default. With a store they live there instead,
          and <C>POST /auth/backchannel-logout</C> lets the auth server end them (
          <GuideLink id="nextidp-store">Sessions in a store</GuideLink>). <C>redisstore.New</C>{" "}
          takes any go-redis v9 client, <C>nextidp.NewMemoryStore()</C> is for one process, and
          anything with <C>Get</C>, <C>Set</C> and <C>Delete</C> works. A store that fails is never
          taken for a signed-out session: the middleware answers 503.
        </p>
        <Code
          language="go"
          title="main.go"
          label="Sessions in Redis"
          code={`config := nextidp.ConfigFromEnv()
config.Store = redisstore.New(redis.NewClient(&redis.Options{Addr: "localhost:6379"}))
idp, err := nextidp.New(config)`}
        />
      </Section>

      <Section id="go-api" title="Protect an API">
        <p className="article__text">
          An API sets its <C>Audience</C> (<C>IDP_AUDIENCE</C>), its own URI exactly as in{" "}
          <C>OAUTH_RESOURCES</C>, and each route names the scopes it needs. A refused token is 401
          or 403 with the challenge, and one that can't be checked is 503, never a pass (
          <GuideLink id="nextidp-api">How APIs check tokens</GuideLink>).
        </p>
        <Code
          language="go"
          title="main.go"
          label="Protecting a Go API"
          code={`api, err := nextidp.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_AUDIENCE

r := chi.NewRouter()
r.With(api.RequireToken(nextidp.Scopes("orders:read"))).Get("/orders",
	func(w http.ResponseWriter, r *http.Request) {
		token := nextidp.TokenFrom(r.Context()) // Subject, ClientID, Scopes, Claims
		json.NewEncoder(w).Encode(listOrders(token.Subject))
	})

// Fiber: app.Get("/orders", fiberidp.RequireToken(api, nextidp.Scopes("orders:read")), handler)`}
        />

        <Subheading id="go-grpc">gRPC services</Subheading>
        <p className="article__text">
          A guard checks each call's token and the scopes its method needs. A method in neither list
          is refused, so a new RPC can't go out open; the health methods can be public for
          Kubernetes' probes.
        </p>
        <Code
          language="go"
          title="server.go"
          label="Protecting a gRPC service"
          code={`guard, err := grpcidp.NewGuard(api, grpcidp.Methods{
	"/orders.v1.Orders/List":   nextidp.Scopes("orders:read"),
	"/orders.v1.Orders/Create": nextidp.Scopes("orders:write"),
}, grpcidp.Public(grpcidp.HealthMethods...))

srv := grpc.NewServer(
	grpc.ChainUnaryInterceptor(guard.Unary()),
	grpc.ChainStreamInterceptor(guard.Stream()),
)
// In a method: grpcidp.TokenFrom(ctx)`}
        />
        <p className="article__text">
          A client sends a service token with <C>grpcidp.ServiceCredentials</C>, or calls on as the
          person with <C>grpcidp.ExchangedCredentials</C>; both need TLS.
        </p>
      </Section>

      <Section id="go-mcp" title="An MCP server">
        <p className="article__text">
          With the MCP Go SDK, <C>mcpidp.RequireBearerToken</C> checks the token with nextidp and
          hands it to the SDK's own middleware, and <C>ResourceMetadata</C> publishes the protected
          resource metadata MCP clients find the auth server from. Its tools call other APIs with{" "}
          <C>ExchangeToken</C>, never with the person's own token (
          <GuideLink id="nextidp-mcp">MCP servers</GuideLink>).
        </p>
        <Code
          language="go"
          title="main.go"
          label="An MCP server with the MCP Go SDK"
          code={`idp, err := nextidp.New(nextidp.Config{
	Issuer:           "https://auth.example.com",
	Audience:         "https://mcp.example.com/mcp", // listed with \`mcp\` in OAUTH_RESOURCES
	ClientID:         os.Getenv("IDP_CLIENT_ID"),     // for token exchange
	ClientSecret:     os.Getenv("IDP_CLIENT_SECRET"),
	ResourceMetadata: &nextidp.ResourceMetadataConfig{Scopes: []string{"mcp:tools"}},
})

server := mcp.NewServer(&mcp.Implementation{Name: "orders", Version: "1"}, nil)
mcp.AddTool(server, &mcp.Tool{Name: "list_orders"}, func(ctx context.Context, req *mcp.CallToolRequest, in Input) (*mcp.CallToolResult, Output, error) {
	person := mcpidp.TokenOf(req.Extra.TokenInfo)
	token, err := idp.ExchangeToken(ctx, person.Raw, nextidp.Resource("https://orders.example.com"))
	... // call the orders API with token, never person.Raw
})

r := chi.NewRouter()
r.Handle("/mcp", mcpidp.RequireBearerToken(idp, nextidp.Scopes("mcp:tools"))(
	mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)))
r.Handle("/.well-known/oauth-protected-resource/*", idp.ResourceMetadata())`}
        />
      </Section>

      <Section id="go-service" title="Call an API as a service">
        <p className="article__text">
          A service with a <strong>machine</strong> client gets tokens of its own, kept until a
          minute before they expire, per scopes and API. <C>ServiceTransport</C> is an{" "}
          <C>http.RoundTripper</C> that sends them to the API's origin only, and gets a new one when
          it answers 401.
        </p>
        <Code
          language="go"
          title="orders.go"
          label="Calling an API as a service from Go"
          code={`svc, err := nextidp.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET, IDP_RESOURCE

transport, err := svc.ServiceTransport(nil, nextidp.Scopes("orders:read")) // IDP_RESOURCE's origin only
client := &http.Client{Transport: transport}
response, err := client.Get("https://orders.example.com/orders")`}
        />
      </Section>

      <Section id="go-management" title="The management API">
        <p className="article__text">
          A service that manages accounts from its own screens looks people up, and asks for them to
          be signed out, disabled or enabled. Nothing it asks for happens until an admin approves it
          (<GuideLink id="security-management">Services that manage accounts</GuideLink>). It needs{" "}
          <C>MANAGEMENT_API=true</C> on the server, and a confidential client with the management
          API and its scopes.
        </p>
        <Code
          language="go"
          title="accounts.go"
          label="The management API's client"
          code={`mgmt, err := management.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_CLIENT_ID, IDP_CLIENT_SECRET

user, err := mgmt.FindUser(ctx, management.ByEmail("ada@example.com")) // nil if none
request, err := mgmt.Disable(ctx, user.ID, management.Reason("Chargeback")) // pending

later, err := mgmt.Request(ctx, request.ID)
// approved, denied (later.Note), expired, failed (later.Problem) or still pending`}
        />
        <DataTable
          caption="The management client's methods"
          head={["Method", "What it does"]}
          rows={[
            [<C key="c">FindUser(ctx, ByEmail(...))</C>, "An account, at once, or nil"],
            [<C key="c">SignOut(ctx, userID)</C>, "Asks for a sign-out everywhere"],
            [<C key="c">Disable(ctx, userID, Until(t), Reason(...))</C>, "Asks for a disable"],
            [<C key="c">Enable(ctx, userID)</C>, "Asks for an enable"],
            [<C key="c">Request(ctx, id)</C>, "One request as it stands"],
            [
              <C key="c">Requests(ctx, RequestFilter{"{...}"})</C>,
              "This service's requests, 50 a page",
            ],
          ]}
        />
        <p className="article__text">
          For a platform with company customers, <C>mgmt.Organizations()</C> is the organization
          API, its directory sync included:{" "}
          <DocsLink page="organizations" id="org-nextidp">
            Organizations
          </DocsLink>
          . The <a href={README}>README</a> lists every setting and option. Releases are tagged{" "}
          <C>packages/nextidp-go/vX.Y.Z</C>, since Go needs the module's folder in the tag.
        </p>
      </Section>

      <Section id="go-webhooks" title="Webhooks">
        <p className="article__text">
          <C>idp.Webhook(handler)</C> is an <C>http.Handler</C> for chi and <C>net/http</C>, and{" "}
          <C>fiberidp.Webhook(idp, handler)</C> the same for Fiber; a handler returning nil answers
          202. It needs <C>ClientID</C>, the service&apos;s own.{" "}
          <C>idp.VerifyWebhook(ctx, contentType, body)</C> checks one yourself.
        </p>
        <p className="article__text">
          The events, what each carries, and the answers and retries are on
          <DocsLink page="webhooks">Webhooks</DocsLink>.
        </p>
      </Section>
    </>
  );
}
