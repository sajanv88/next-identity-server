import { ArrowRightIcon, CheckCircleIcon } from "@nuvui/icons";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@nuvui/react";
import type { Route } from "next";
import Link from "next/link";
import { DOCS_PAGES, repo } from "@/content/site";
import { Code } from "../code/code";
import "./sdks.scss";

/** The four packages, one per language: the same features, routes and settings in each. The
 * versions are the latest releases; bump them with each SDK release. */
const PACKAGES = [
  {
    language: "Node.js",
    version: "0.10.0",
    registry: "npm",
    registryUrl: "https://www.npmjs.com/package/nextidp",
    readme: repo("tree/main/packages/nextidp#readme"),
    guide: "node",
    about: "Node 24 or later, or an edge runtime: Cloudflare Workers, Vercel Edge, Deno and Bun.",
    install: "npm i nextidp",
    frameworks: ["Next.js", "Express", "Fastify", "Hono", "NestJS", "Node's http"],
  },
  {
    language: "Python",
    version: "0.7.0",
    registry: "PyPI",
    registryUrl: "https://pypi.org/project/nextidp/",
    readme: repo("tree/main/packages/nextidp-py#readme"),
    guide: "python",
    about: "Python 3.11 or later: nextidp.Idp for WSGI apps, nextidp.aio.Idp for asyncio.",
    install: `pip install "nextidp[fastapi]"`,
    frameworks: ["FastAPI", "Flask", "MCP Python SDK", "httpx"],
  },
  {
    language: ".NET",
    version: "0.4.0",
    registry: "NuGet",
    registryUrl: "https://www.nuget.org/packages/NextIdp.AspNetCore",
    readme: repo("tree/main/packages/nextidp-dotnet#readme"),
    guide: "dotnet",
    about: ".NET 10 or later, on ASP.NET Core's own handlers. The core works with Native AOT.",
    install: "dotnet add package NextIdp.AspNetCore",
    frameworks: ["ASP.NET Core", "Razor Pages", "Blazor", "gRPC", "MCP C# SDK"],
  },
  {
    language: "Go",
    version: "0.2.0",
    registry: "pkg.go.dev",
    registryUrl: "https://pkg.go.dev/github.com/sajanv88/next-identity-server/packages/nextidp-go",
    readme: repo("tree/main/packages/nextidp-go#readme"),
    guide: "go",
    about: "Go 1.26 or later, on net/http. Fiber and gRPC are compiled only when imported.",
    install: "go get github.com/sajanv88/next-identity-server/packages/nextidp-go",
    frameworks: ["chi", "net/http", "Fiber", "gRPC", "MCP Go SDK"],
  },
];

/** What all four packages do, the same way. */
const SHARED = [
  {
    title: "Sign-in, the whole of it",
    text: "The code flow with PKCE, the ID token's checks, tokens refreshed before they expire, sign-in in the person's language, and sign-out of the app or of this server too.",
  },
  {
    title: "Sessions in a cookie or a store",
    text: "An encrypted cookie needs no database. With Redis or your own store, back-channel logout ends the app's sessions when this server ends theirs.",
  },
  {
    title: "Tokens for your APIs",
    text: "Each request's token checked against the published keys or by introspection, then its scopes, with the 401 and 403 challenges.",
  },
  {
    title: "MCP servers, services and webhooks",
    text: "Protected resource metadata for MCP clients, token exchange to call the next API as the person, client-credential tokens for jobs, and the server's webhooks, checked against its keys.",
  },
];

/** Signing people in, one framework a tab: views of the same thing, so tabs fit. */
const SNIPPETS = [
  {
    value: "next",
    name: "Next.js",
    about: "One call, its route, and the proxy, which sends signed-out visitors to sign in.",
    title: "src/auth.ts",
    language: "ts",
    code: `import { idp } from "nextidp/next";

// IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL and IDP_SECRET, read on first use.
export const auth = idp();

// src/app/auth/[...nextidp]/route.ts
export const { GET, POST } = auth.routes();

// src/proxy.ts
export const proxy = auth.proxy({ protect: ["/dashboard"] });

// src/app/dashboard/page.tsx
const session = await auth.requireSession("/dashboard");`,
  },
  {
    value: "express",
    name: "Express",
    about: "Middleware for nextidp's routes, and the session on every other request.",
    title: "app.ts",
    language: "ts",
    code: `import express from "express";
import { idp } from "nextidp/express";

const auth = idp();
const app = express();

app.use(auth.express()); // /auth/login, /auth/callback, /auth/logout

app.get("/dashboard", auth.requireSession(), (req, res) => {
  res.render("dashboard", { user: auth.sessionOf(req)?.user });
});`,
  },
  {
    value: "hono",
    name: "Hono",
    about: "Web APIs only, so it runs on Workers, Deno and Bun as well as Node.",
    title: "src/index.ts",
    language: "ts",
    code: `import { Hono } from "hono";
import { idp, type IdpEnv } from "nextidp/hono";

const auth = idp();
const app = new Hono<IdpEnv>();

app.all("/auth/*", auth.routes());
app.use(auth.middleware()); // c.get("session"), refreshed before it expires

app.get("/dashboard", auth.requireSession(), (c) =>
  c.text(\`Hello, \${c.get("session")?.user.name}\`),
);`,
  },
  {
    value: "fastapi",
    name: "FastAPI",
    about: "ASGI middleware for the routes, and the session as a dependency.",
    title: "app.py",
    language: "python",
    code: `from typing import Annotated

from fastapi import Depends, FastAPI
from nextidp import Session
from nextidp.fastapi import Idp

idp = Idp()  # IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL and IDP_SECRET
app = FastAPI(lifespan=idp.lifespan)
idp.install(app, sign_in=True)  # /auth/login, /auth/callback, /auth/logout


@app.get("/dashboard")
async def dashboard(session: Annotated[Session, Depends(idp.require_session)]):
    return {"hello": session.user.name}`,
  },
  {
    value: "flask",
    name: "Flask",
    about: "An extension for the routes, and a decorator for the views that need a session.",
    title: "app.py",
    language: "python",
    code: `from flask import Flask
from nextidp.flask import Idp, current_session, require_session

app = Flask(__name__)
Idp(app, sign_in=True)  # IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL and IDP_SECRET


@app.get("/dashboard")
@require_session
def dashboard():
    return {"hello": current_session().user.name}`,
  },
  {
    value: "aspnetcore",
    name: "ASP.NET Core",
    about: "ASP.NET Core's own cookie and OpenID Connect handlers, so [Authorize] just works.",
    title: "Program.cs",
    language: "csharp",
    code: `var builder = WebApplication.CreateBuilder(args);

// The NextIdp section of appsettings.json, else IDP_ISSUER, IDP_CLIENT_ID and IDP_APP_URL
builder.Services.AddNextIdp(builder.Configuration).AddSignIn();

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapNextIdp(); // /auth/login, /auth/callback, /auth/logout

app.MapGet("/dashboard", async (HttpContext context) =>
    $"Hello, {(await context.GetNextIdpSessionAsync())!.Name}").RequireAuthorization();

app.Run();`,
  },
  {
    value: "chi",
    name: "chi",
    about: "Middleware on net/http, so the same code fits http.ServeMux. Fiber has its own.",
    title: "main.go",
    language: "go",
    code: `idp, err := nextidp.New(nextidp.ConfigFromEnv()) // IDP_ISSUER, IDP_CLIENT_ID, IDP_APP_URL, IDP_SECRET
if err != nil {
	log.Fatal(err)
}

r := chi.NewRouter()
r.Use(idp.Middleware)          // the session, refreshed before it expires
r.Mount("/auth", idp.Routes()) // /auth/login, /auth/callback, /auth/logout

r.With(idp.RequireSession).Get("/dashboard", func(w http.ResponseWriter, r *http.Request) {
	fmt.Fprintf(w, "Hello, %s", nextidp.SessionFrom(r.Context()).User.Name)
})`,
  },
];

const guideOf = (key: string) => DOCS_PAGES.find((page) => page.key === key)?.href ?? "/docs";

export function Sdks() {
  return (
    <section className="section" id="sdks" aria-labelledby="sdks-title">
      <div className="section__inner">
        <div className="section__intro">
          <p className="section__eyebrow">SDKs</p>
          <h2 className="section__title" id="sdks-title">
            nextidp, for Node.js, Python, .NET and Go
          </h2>
          <p className="section__lead">
            An app's whole side of sign-in, and an API's side of tokens, in one call. All four
            packages have the same routes and settings, and the Node, Python and Go ones the same
            cookies, so a Node app and a Go app can even share sessions.
          </p>
        </div>
        <div className="sdks">
          <ul className="sdks__packages">
            {PACKAGES.map((pkg) => (
              <li key={pkg.language}>
                <Card className="sdks__card">
                  <CardHeader>
                    <CardTitle asChild>
                      <h3>{pkg.language}</h3>
                    </CardTitle>
                    <CardDescription>{pkg.about}</CardDescription>
                    <CardAction>
                      <Badge intent="primary" variant="outline">
                        v{pkg.version}
                      </Badge>
                    </CardAction>
                  </CardHeader>
                  <CardContent className="sdks__content">
                    <Code
                      code={pkg.install}
                      language="sh"
                      title="Terminal"
                      label={`Installing nextidp for ${pkg.language}`}
                    />
                    <ul className="sdks__frameworks" aria-label={`Works with, in ${pkg.language}`}>
                      {pkg.frameworks.map((framework) => (
                        <li key={framework}>
                          <Badge variant="outline">{framework}</Badge>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                  <CardFooter className="sdks__footer">
                    <Button asChild intent="ghost" size="sm">
                      <a href={pkg.registryUrl}>{pkg.registry}</a>
                    </Button>
                    <Button asChild intent="ghost" size="sm">
                      <a href={pkg.readme}>README</a>
                    </Button>
                    <Button asChild intent="secondary" size="sm">
                      <Link href={guideOf(pkg.guide) as Route}>
                        The guide
                        <ArrowRightIcon size={16} />
                      </Link>
                    </Button>
                  </CardFooter>
                </Card>
              </li>
            ))}
          </ul>
          <ul className="sdks__shared">
            {SHARED.map((item) => (
              <li key={item.title} className="sdks__item">
                <CheckCircleIcon size={20} className="sdks__icon" />
                <div className="sdks__text">
                  <h3 className="sdks__title">{item.title}</h3>
                  <p className="sdks__description">{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="sdks__examples">
            <h3 className="sdks__heading" id="sdks-examples-title">
              Signing people in, in your framework
            </h3>
            <Tabs defaultValue="next" className="sdks__tabs">
              <TabsList aria-labelledby="sdks-examples-title">
                {SNIPPETS.map((snippet) => (
                  <TabsTrigger key={snippet.value} value={snippet.value}>
                    {snippet.name}
                  </TabsTrigger>
                ))}
              </TabsList>
              {SNIPPETS.map((snippet) => (
                <TabsContent key={snippet.value} value={snippet.value}>
                  <div className="sdks__panel">
                    <p className="sdks__about">{snippet.about}</p>
                    <Code
                      code={snippet.code}
                      language={snippet.language}
                      title={snippet.title}
                      label={`nextidp with ${snippet.name}`}
                    />
                  </div>
                </TabsContent>
              ))}
            </Tabs>
          </div>
        </div>
      </div>
    </section>
  );
}
