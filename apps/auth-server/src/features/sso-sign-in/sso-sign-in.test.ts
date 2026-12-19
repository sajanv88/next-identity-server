// /login/sso's server side, against the real auth configuration (PGlite): which company an
// address goes to, and where it comes back.
import { beforeAll, describe, expect, it } from "vitest";
import { SSO_REFUSALS } from "@/shared/auth/single-sign-on";
import { createHarness } from "@/shared/auth/test-harness";
import {
  companySignInChoice,
  companySignInPath,
  loginHintOf,
  organizationHintOf,
} from "./server/pages";
import { ssoProblem } from "./server/problems";
import { ssoTargets, startOrganizationSignIn, startSsoSignIn } from "./server/sso-sign-in";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const IDP = "https://idp.acme.example";
const ACME = "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01";
const GLOBEX = "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c02";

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
    await h.sql(
      `insert into organizations (id, name) values ($1, 'Acme Corp'), ($2, 'Globex Corp')`,
      [ACME, GLOBEX],
    );
    await h.sql(
      `update sso_providers set organization_id = case provider_id when 'acme' then $1::uuid else $2::uuid end`,
      [ACME, GLOBEX],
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

  it("starts the sign-in of the organization an app names, with the app's hint if any", async () => {
    const outcome = await startOrganizationSignIn(
      h.browser("203.0.113.122").caller(),
      h.database,
      { organizationId: ACME, callbackURL: "/", errorCallbackURL: "/login/sso" },
      "",
    );
    expect(outcome).toMatchObject({ kind: "redirect", providerName: "Acme" });
    const url = new URL(outcome.kind === "redirect" ? outcome.url : "http://x");
    expect(`${url.origin}${url.pathname}`).toBe(`${IDP}/authorize`);
    expect(url.searchParams.has("login_hint")).toBe(false);

    const hinted = await startOrganizationSignIn(
      h.browser("203.0.113.122").caller(),
      h.database,
      {
        organizationId: ACME,
        loginHint: "ada@acme.example",
        callbackURL: "/",
        errorCallbackURL: "/login/sso",
      },
      "",
    );
    const hintedUrl = new URL(hinted.kind === "redirect" ? hinted.url : "http://x");
    expect(hintedUrl.searchParams.get("login_hint")).toBe("ada@acme.example");
  });

  it("starts nothing for an organization without a provider that signs people in", async () => {
    for (const organizationId of [GLOBEX, "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c99"]) {
      expect(
        await startOrganizationSignIn(
          h.browser("203.0.113.123").caller(),
          h.database,
          { organizationId, callbackURL: "/", errorCallbackURL: "/login/sso" },
          "",
        ),
      ).toEqual({ kind: "no-provider" });
    }
  });

  it("reads an app's organization only when it's an id", () => {
    expect(organizationHintOf(`client_id=x&organization=${ACME.toUpperCase()}&sig=y`)).toBe(ACME);
    for (const query of ["client_id=x&sig=y", "organization=acme", "organization=%20"]) {
      expect(organizationHintOf(query)).toBeUndefined();
    }
  });

  it("offers the password instead only where the company doesn't require its sign-in", () => {
    const query = "client_id=x&sig=y";
    const allowed = { enforced: false };
    const required = { enforced: true };
    const options = { passwordChosen: false, turnstile: false };
    expect(companySignInPath(query, undefined, options)).toBeUndefined();
    expect(companySignInPath(query, allowed, options)).toBe(`/login/sso/start?${query}`);
    expect(companySignInPath(query, allowed, { ...options, turnstile: true })).toBe(
      `/login/sso?${query}`,
    );
    expect(companySignInPath(query, allowed, { ...options, passwordChosen: true })).toBeUndefined();
    expect(companySignInPath(query, required, { ...options, passwordChosen: true })).toBe(
      `/login/sso/start?${query}`,
    );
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
    expect(ssoProblem(SSO_REFUSALS.notProvisioned)).toBe("notProvisioned");
    expect(ssoProblem("toString")).toBe("general");
    expect(ssoProblem("anything")).toBe("general");
  });
});
