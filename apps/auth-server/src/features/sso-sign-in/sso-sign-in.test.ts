// /login/sso's server side, against the real auth configuration (PGlite): which company an
// address goes to, and where it comes back.
import { beforeAll, describe, expect, it } from "vitest";
import { SSO_REFUSALS } from "@/shared/auth/single-sign-on";
import { createHarness } from "@/shared/auth/test-harness";
import { companySignInChoice, loginHintOf } from "./server/pages";
import { ssoProblem } from "./server/problems";
import { ssoTargets, startSsoSignIn } from "./server/sso-sign-in";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const IDP = "https://idp.acme.example";

describe("signing in through a company", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
    await h.sql(
      `insert into sso_providers (provider_id, issuer, domain, domain_verified, name, oidc_config)
       values ('acme', $1, 'acme.example', true, 'Acme', $2),
              ('globex', 'https://idp.globex.example', 'globex.example', false, 'Globex', $2)`,
      [
        IDP,
        JSON.stringify({
          issuer: IDP,
          clientId: "acme-client",
          clientSecret: "secret",
          authorizationEndpoint: `${IDP}/authorize`,
          tokenEndpoint: `${IDP}/token`,
          jwksEndpoint: `${IDP}/jwks`,
          tokenEndpointAuthentication: "client_secret_basic",
          pkce: true,
          scopes: ["openid", "email", "profile"],
        }),
      ],
    );
  });

  it("comes back to returnTo, or to this page with what it was opened with", () => {
    expect(ssoTargets("", "/")).toEqual({
      callbackURL: "/account/security",
      errorCallbackURL: "/login/sso",
    });
    expect(ssoTargets("", "/admin/users")).toEqual({
      callbackURL: "/admin/users",
      errorCallbackURL: "/login/sso?returnTo=%2Fadmin%2Fusers",
    });
    expect(ssoTargets("client_id=x&sig=y", "/").errorCallbackURL).toBe(
      "/login/sso?client_id=x&sig=y",
    );
  });

  it("sends an address to its company's provider, with the address as a hint", async () => {
    const outcome = await startSsoSignIn(
      h.browser("203.0.113.120").caller(),
      h.database,
      {
        email: "ada@eu.acme.example",
        callbackURL: "/account/security",
        errorCallbackURL: "/login/sso",
      },
      "",
    );
    expect(outcome).toMatchObject({ kind: "redirect", providerName: "Acme" });
    const url = new URL(outcome.kind === "redirect" ? outcome.url : "http://x");
    expect(`${url.origin}${url.pathname}`).toBe(`${IDP}/authorize`);
    expect(url.searchParams.get("login_hint")).toBe("ada@eu.acme.example");
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${h.env.betterAuthUrl}/api/auth/sso/callback/acme`,
    );
  });

  it("finds no provider for another domain, or an unverified one", async () => {
    for (const email of ["pat@example.com", "eve@globex.example"]) {
      expect(
        await startSsoSignIn(
          h.browser("203.0.113.121").caller(),
          h.database,
          { email, callbackURL: "/", errorCallbackURL: "/login/sso" },
          "",
        ),
      ).toEqual({ kind: "no-provider" });
    }
  });

  it("reads an app's login_hint only when it's an email address", () => {
    expect(loginHintOf("client_id=x&login_hint=Ada%40Acme.example&sig=y")).toBe("ada@acme.example");
    for (const query of ["client_id=x&sig=y", "login_hint=ada", "login_hint=%20"]) {
      expect(loginHintOf(query)).toBeUndefined();
    }
  });

  it("takes the choice of a password off /login's query, before the signature is read", () => {
    expect(companySignInChoice({ client_id: "x", sig: "y", sso: "skip" })).toEqual({
      query: { client_id: "x", sig: "y" },
      passwordChosen: true,
    });
    expect(companySignInChoice({ sso: "other" }).passwordChosen).toBe(false);
  });

  it("explains only the refusals it knows", () => {
    expect(ssoProblem(SSO_REFUSALS.notProvisioned).title).toBe(
      "You don't have an account here yet",
    );
    expect(ssoProblem("toString").text).toBe(ssoProblem("anything").text);
  });
});
