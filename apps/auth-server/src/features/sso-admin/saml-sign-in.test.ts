// Signing in through a company's SAML identity provider, with the real createAuth()
// configuration: the provider added from its metadata as the admin screen adds it, then a
// person signed in with a response samlify signs, as Okta or Entra ID would.
import { createHash, randomBytes } from "node:crypto";
import * as samlify from "samlify";
import { beforeAll, describe, expect, it } from "vitest";
import { APP_ORIGIN, BASE_URL, createHarness } from "@/shared/auth/test-harness";
import { createSamlIdp } from "@/shared/auth/test-saml-idp";
import { addSamlProvider, type SsoAdminDeps } from "./server/providers";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Idp = Awaited<ReturnType<typeof createSamlIdp>>["idp"];

const password = "correct horse battery staple";
const IDP = "https://idp.globex.example";
/** An IdP that asks for signed sign-in requests, as Keycloak, ADFS and Shibboleth do. */
const STRICT_IDP = "https://idp.initech.example";

describe("signing in through a SAML identity provider", () => {
  let h: Harness;
  let idp: Idp;
  let strictIdp: Idp;
  let admin: ReturnType<Harness["browser"]>;
  let nextIp = 1;

  beforeAll(async () => {
    h = await createHarness();
    const email = "admin@localtest.me";
    await h.auth.api.signUpEmail({ body: { email, password, name: "Admin" } });
    await h.sql("update users set role = 'admin', email_verified = true where email = $1", [email]);
    admin = h.browser("203.0.113.130");
    await admin.request("POST", "/api/auth/sign-in/email", { json: { email, password } });

    const created = await createSamlIdp({ entityId: IDP, ssoUrl: `${IDP}/sso` });
    idp = created.idp;
    const deps: SsoAdminDeps = {
      call: admin.caller(),
      db: h.database,
      env: h.env,
      endPolicySessions: h.endPolicySessions,
    };
    const added = await addSamlProvider(deps, {
      name: "Globex",
      metadataUrl: "",
      metadataXml: created.metadata,
      domains: ["globex.example"],
    });
    expect(added).toEqual({ ok: true, providerId: "globex" });

    const strict = await createSamlIdp({
      entityId: STRICT_IDP,
      ssoUrl: `${STRICT_IDP}/sso`,
      signedRequests: true,
    });
    strictIdp = strict.idp;
    expect(
      await addSamlProvider(deps, {
        name: "Initech",
        metadataUrl: "",
        metadataXml: strict.metadata,
        domains: ["initech.example"],
      }),
    ).toEqual({ ok: true, providerId: "initech" });
    await h.sql("update sso_providers set domain_verified = true");
  });

  /** /login/sso's call, the IdP reading the request, and its signed answer posted to the ACS. */
  async function signIn(
    email: string,
    signer: Idp = idp,
    answerRequest = true,
    { providerId = "globex", from = idp, origin = IDP } = {},
  ) {
    const browser = h.browser(`198.51.100.${nextIp++}`);
    const start = await browser.caller()({
      path: "/sign-in/sso",
      body: { email, callbackURL: "/account/security", errorCallbackURL: "/login" },
    });
    const url = new URL(String(start.ok && start.data.url));
    expect(`${url.origin}${url.pathname}`).toBe(`${origin}/sso`);
    const relayState = url.searchParams.get("RelayState") ?? "";

    const spMetadata = await browser.request(
      "GET",
      `/api/auth/sso/saml2/sp/metadata?providerId=${providerId}`,
    );
    const sp = samlify.ServiceProvider({ metadata: await spMetadata.text() });
    // An IdP that asks for signed requests checks this one against our metadata's certificate.
    // The signed part of a redirect is the query as sent, up to the signature.
    const octetString = url.search
      .slice(1)
      .split("&")
      .filter((part) => /^(SAMLRequest|RelayState|SigAlg)=/.test(part))
      .join("&");
    const request = await from.parseLoginRequest(sp, "redirect", {
      query: Object.fromEntries(url.searchParams),
      octetString,
    } as never);
    // samlify's types don't describe the request info it reads: only extract.request.id.
    const requestInfo = (
      answerRequest ? { extract: { request: { id: request.extract.request?.id } } } : {}
    ) as never;
    const response = (await signer.createLoginResponse(
      sp,
      requestInfo,
      "post",
      { email },
      undefined,
      false,
      relayState,
    )) as { context: string };
    const acs = await browser.request("POST", `/api/auth/sso/saml2/sp/acs/${providerId}`, {
      form: { SAMLResponse: response.context, RelayState: relayState },
    });
    return { browser, location: acs.headers.get("location") ?? "" };
  }

  async function sessionsOf(email: string) {
    const { rows } = await h.sql(
      "select s.sso_provider_id, u.email_verified from sessions s join users u on u.id = s.user_id where u.email = $1",
      [email],
    );
    return rows;
  }

  it("still starts when an app asks for a fresh sign-in, which SAML can't pass on", async () => {
    const cookie = [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const redirectUri = `${APP_ORIGIN}/oidc/callback`;
    const client = await h.auth.api.adminCreateOAuthClient({
      body: {
        client_name: "Step-up app",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        require_pkce: true,
      },
      headers: new Headers({ cookie }),
    });
    const browser = h.browser(`198.51.100.${nextIp++}`);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: "openid email",
      state: "app-state",
      code_challenge: createHash("sha256").update(randomBytes(32)).digest("base64url"),
      code_challenge_method: "S256",
      prompt: "login",
      max_age: "60",
    });
    const authorize = await browser.request("GET", `/api/auth/oauth2/authorize?${query}`);
    const login = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    const start = await browser.caller()({
      path: "/sign-in/sso",
      body: { providerId: "globex", callbackURL: "/account/security", errorCallbackURL: "/login" },
      oauthQuery: login.search.slice(1),
    });
    expect(start.ok && new URL(String(start.data.url)).origin).toBe(IDP);
  });

  it("signs a new person in, their email confirmed, the provider on the session", async () => {
    const { location } = await signIn("ada@globex.example");
    expect(location).toBe("/account/security");
    expect(await sessionsOf("ada@globex.example")).toEqual([
      { sso_provider_id: "globex", email_verified: true },
    ]);
  });

  it("refuses a response signed by anyone but the provider", async () => {
    const forger = await createSamlIdp({ entityId: IDP, ssoUrl: `${IDP}/sso` });
    const { location } = await signIn("eve@globex.example", forger.idp);
    expect(new URL(location, "http://x").searchParams.get("error")).toBeTruthy();
    expect(await sessionsOf("eve@globex.example")).toEqual([]);
  });

  it("refuses a response to a request this server didn't make", async () => {
    const { location } = await signIn("mallory@globex.example", idp, false);
    expect(new URL(location, "http://x").searchParams.get("error")).toBeTruthy();
    expect(await sessionsOf("mallory@globex.example")).toEqual([]);
  });

  it("signs its requests for an IdP that asks, which checks them against our metadata", async () => {
    const spMetadata = await h
      .browser("198.51.100.200")
      .request("GET", "/api/auth/sso/saml2/sp/metadata?providerId=initech");
    const sp = samlify.ServiceProvider({ metadata: await spMetadata.text() });
    expect(sp.entityMeta.isAuthnRequestSigned()).toBe(true);

    const { location } = await signIn("bob@initech.example", strictIdp, true, {
      providerId: "initech",
      from: strictIdp,
      origin: STRICT_IDP,
    });
    expect(location).toBe("/account/security");
    expect(await sessionsOf("bob@initech.example")).toEqual([
      { sso_provider_id: "initech", email_verified: true },
    ]);
  });
});
