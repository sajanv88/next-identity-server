// The oidc-clients feature against the real auth configuration (PGlite): its form rules, and
// the server functions its actions call, as admins and as someone who isn't one.
import { createHash, randomBytes } from "node:crypto";
import type { OAuthClientSummary } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { allowInsecureRedirectUri } from "@/shared/auth/auth-config";
import { registrationTokenHash } from "@/shared/auth/client-registration";
import { APP_ORIGIN, BASE_URL, createHarness, linkIn } from "@/shared/auth/test-harness";
import { parseForm } from "@/shared/validation/field-errors";
import { CreateClientSchema, redirectUriLines, UpdateClientSchema } from "./schemas/client";
import { CreateRegistrationTokenSchema } from "./schemas/registration-token";
import {
  createClient,
  deleteClient,
  rotateClientSecret,
  setSelfRegisteredClientDisabledByAdmin,
  toClientRow,
  updateClient,
} from "./server/clients";
import {
  createRegistrationToken,
  revokeRegistrationToken,
  toRegistrationTokenRow,
} from "./server/registration-tokens";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const redirectUri = `${APP_ORIGIN}/oidc/callback`;

describe("create-client form rules", () => {
  it("reads one redirect URI per line, ignoring blank lines and spaces", () => {
    expect(redirectUriLines(" https://a.example.com/cb \r\n\n https://b.example.com/cb\n")).toEqual(
      ["https://a.example.com/cb", "https://b.example.com/cb"],
    );
    expect(
      parseForm(CreateClientSchema, {
        name: " Example app ",
        kind: "public",
        redirectUris: "https://a.example.com/cb",
      }),
    ).toEqual({
      ok: true,
      value: { name: "Example app", kind: "public", redirectUris: ["https://a.example.com/cb"] },
    });
  });

  it("asks for a name, a kind and full addresses without a fragment", () => {
    expect(parseForm(CreateClientSchema, { name: " ", kind: "other", redirectUris: "" })).toEqual({
      ok: false,
      errors: {
        name: "Give the app a name.",
        kind: "Choose the kind of app.",
        redirectUris: "Add at least one redirect URI.",
      },
    });
    for (const redirectUris of ["app.example.com/cb", "https://a.example.com/cb#x", "ftp://x/y"]) {
      expect(
        parseForm(CreateClientSchema, { name: "A", kind: "public", redirectUris }),
      ).toMatchObject({ ok: false, errors: { redirectUris: expect.stringMatching(/in full/) } });
    }
    const eleven = Array.from({ length: 11 }, (_, i) => `https://a.example.com/${i}`).join("\n");
    expect(
      parseForm(CreateClientSchema, { name: "A", kind: "public", redirectUris: eleven }),
    ).toMatchObject({ ok: false, errors: { redirectUris: "Add at most 10 redirect URIs." } });
  });

  it("edits the name and redirect URIs with the same rules, and needs the client ID", () => {
    expect(
      parseForm(UpdateClientSchema, {
        clientId: "abc",
        name: " Renamed ",
        redirectUris: "https://a.example.com/cb\nhttps://b.example.com/cb",
      }),
    ).toEqual({
      ok: true,
      value: {
        clientId: "abc",
        name: "Renamed",
        redirectUris: ["https://a.example.com/cb", "https://b.example.com/cb"],
      },
    });
    expect(parseForm(UpdateClientSchema, { clientId: "", name: "", redirectUris: "x" })).toEqual({
      ok: false,
      errors: {
        clientId: expect.any(String),
        name: "Give the app a name.",
        redirectUris: expect.stringMatching(/in full/),
      },
    });
  });

  it("lists a client by kind, without its secret", () => {
    const createdAt = new Date("2026-11-21T10:00:00Z");
    const summary: OAuthClientSummary = {
      id: "1",
      clientId: "abc",
      name: null,
      tokenEndpointAuthMethod: "none",
      redirectUris: [redirectUri],
      scopes: null,
      disabled: false,
      metadata: null,
      origin: "admin",
      createdAt,
    };
    expect(toClientRow(summary)).toEqual({
      clientId: "abc",
      name: "abc",
      kind: "public",
      redirectUris: [redirectUri],
      disabled: false,
      origin: "admin",
      tokenExchange: [],
      createdAt: "2026-11-21T10:00:00.000Z",
    });
    expect(toClientRow({ ...summary, tokenEndpointAuthMethod: null }).kind).toBe("confidential");
    // An MCP client made it itself.
    expect(toClientRow({ ...summary, origin: "registration" }).origin).toBe("registration");
    // A token exchange policy from provisioning, as the list names it.
    expect(
      toClientRow({
        ...summary,
        metadata: {
          token_exchange: [
            {
              from: "https://mcp.example.com/mcp",
              to: ["https://api.example.com"],
              scopes: ["crm:read"],
            },
          ],
        },
      }).tokenExchange,
    ).toEqual(["https://mcp.example.com/mcp → https://api.example.com (crm:read)"]);
  });
});

describe("managing clients", () => {
  let h: Harness;
  let first: Headers;
  let second: Headers;
  let user: Headers;
  let ada: Browser;

  async function signUp(email: string, ip: string): Promise<Browser> {
    const browser = h.browser(ip);
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: "User" },
    });
    await browser.request("GET", linkIn(h.emails.at(-1)));
    return browser;
  }

  const cookies = (browser: Browser) =>
    new Headers({ cookie: [...browser.jar].map(([name, value]) => `${name}=${value}`).join("; ") });

  beforeAll(async () => {
    h = await createHarness();
    const a = await signUp("first@example.com", "203.0.113.130");
    const b = await signUp("second@example.com", "203.0.113.131");
    await h.sql("update users set role = 'admin' where email in ($1, $2)", [
      "first@example.com",
      "second@example.com",
    ]);
    first = cookies(a);
    second = cookies(b);
    ada = await signUp("ada@example.com", "203.0.113.132");
    user = cookies(ada);
  });

  /** Ada signs in to the client and allows it: the code and the PKCE verifier to redeem it. */
  async function codeFor(clientId: string): Promise<{ code: string; verifier: string }> {
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "openid offline_access",
      state: "st",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const authorize = await ada.request("GET", `/api/auth/oauth2/authorize?${query}`);
    const location = new URL(authorize.headers.get("location") ?? "", BASE_URL);
    // Allowed before: straight back to the app.
    const direct = location.searchParams.get("code");
    if (direct) return { code: direct, verifier };
    const answer = (await (
      await ada.request("POST", "/api/auth/oauth2/consent", {
        json: { accept: true, oauth_query: location.search.slice(1) },
      })
    ).json()) as { url: string };
    return { code: new URL(answer.url).searchParams.get("code") ?? "", verifier };
  }

  function redeem(clientId: string, clientSecret: string, code: string, verifier: string) {
    return h.auth.handler(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
          "content-type": "application/x-www-form-urlencoded",
          "x-forwarded-for": "198.51.100.60",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        }).toString(),
      }),
    );
  }

  it("creates a public client: no secret, PKCE required, refresh tokens allowed", async () => {
    const result = await createClient(h.auth, first, {
      name: "Single-page app",
      kind: "public",
      redirectUris: [redirectUri],
    });
    if (!result.ok) throw new Error(result.problem);
    expect(result.value.clientSecret).toBeUndefined();
    const { rows } = await h.sql(
      "select client_secret, token_endpoint_auth_method, require_pkce, grant_types, reference_id from oauth_clients where client_id = $1",
      [result.value.clientId],
    );
    expect(rows).toEqual([
      {
        client_secret: null,
        token_endpoint_auth_method: "none",
        require_pkce: true,
        grant_types: ["authorization_code", "refresh_token"],
        reference_id: "admins",
      },
    ]);
    // Nothing to rotate.
    expect(await rotateClientSecret(h.auth, first, result.value.clientId)).toEqual({
      ok: false,
      problem: "not-confidential",
    });
  });

  it("creates a confidential client whose secret is stored hashed, and any admin rotates it", async () => {
    const created = await createClient(h.auth, first, {
      name: "Server app",
      kind: "confidential",
      redirectUris: [redirectUri],
    });
    if (!created.ok) throw new Error(created.problem);
    const { clientId, clientSecret: oldSecret = "" } = created.value;
    expect(oldSecret).not.toBe("");
    const { rows } = await h.sql(
      "select client_secret, require_pkce from oauth_clients where client_id = $1",
      [clientId],
    );
    expect(rows[0]).toMatchObject({ require_pkce: true });
    expect((rows[0] as { client_secret: string }).client_secret).not.toContain(oldSecret);

    // Another admin rotates it: the new secret works, the old one doesn't.
    const rotated = await rotateClientSecret(h.auth, second, clientId);
    if (!rotated.ok) throw new Error(rotated.problem);
    const newSecret = rotated.value.clientSecret ?? "";
    expect(newSecret).not.toBe(oldSecret);

    const before = await codeFor(clientId);
    expect((await redeem(clientId, oldSecret, before.code, before.verifier)).status).toBe(401);
    const after = await codeFor(clientId);
    const tokens = await redeem(clientId, newSecret, after.code, after.verifier);
    expect(tokens.status).toBe(200);
    expect(await tokens.json()).toHaveProperty("refresh_token");
  });

  it("refuses a non-loopback http:// redirect URI with a message for the field", async () => {
    expect(
      await createClient(h.auth, first, {
        name: "X",
        kind: "public",
        redirectUris: ["http://evil.example.com/cb"],
      }),
    ).toEqual({ ok: false, problem: "invalid-redirect-uri" });
  });

  it("takes http:// redirect URIs on this machine while developing, never a LAN address", async () => {
    for (const uri of [
      "http://localhost:5173/callback",
      "http://127.0.0.1:8080/callback",
      "http://[::1]:3000/callback",
    ]) {
      const created = await createClient(h.auth, first, {
        name: "Dev server",
        kind: "public",
        redirectUris: [uri],
      });
      expect(created.ok, uri).toBe(true);
    }
    expect(
      await createClient(h.auth, first, {
        name: "LAN",
        kind: "public",
        redirectUris: ["http://192.168.1.5:3000/callback"],
      }),
    ).toEqual({ ok: false, problem: "invalid-redirect-uri" });
  });

  it("says a request without an admin session isn't allowed", async () => {
    const input = { name: "Signed out", kind: "public" as const, redirectUris: [redirectUri] };
    expect(await createClient(h.auth, new Headers(), input)).toEqual({
      ok: false,
      problem: "not-allowed",
    });
  });

  it("lets any admin rename a client and change its redirect URIs, keeping its kind", async () => {
    const created = await createClient(h.auth, first, {
      name: "Before",
      kind: "confidential",
      redirectUris: [redirectUri],
    });
    if (!created.ok) throw new Error(created.problem);
    const { clientId } = created.value;
    const uris = [redirectUri, `${APP_ORIGIN}/oidc/callback-2`];

    expect(
      await updateClient(h.auth, second, { clientId, name: "After", redirectUris: uris }),
    ).toEqual({ ok: true, value: null });
    const { rows } = await h.sql(
      "select name, redirect_uris, token_endpoint_auth_method, client_secret is not null as has_secret from oauth_clients where client_id = $1",
      [clientId],
    );
    expect(rows).toEqual([
      {
        name: "After",
        redirect_uris: uris,
        token_endpoint_auth_method: "client_secret_basic",
        has_secret: true,
      },
    ]);
  });

  it("refuses an edit with a non-loopback http:// redirect URI, or of a missing client", async () => {
    const created = await createClient(h.auth, first, {
      name: "Strict",
      kind: "public",
      redirectUris: [redirectUri],
    });
    if (!created.ok) throw new Error(created.problem);
    expect(
      await updateClient(h.auth, first, {
        clientId: created.value.clientId,
        name: "Strict",
        redirectUris: ["http://evil.example.com/cb"],
      }),
    ).toEqual({ ok: false, problem: "invalid-redirect-uri" });
    expect(
      await updateClient(h.auth, first, {
        clientId: "no-such-client",
        name: "X",
        redirectUris: [redirectUri],
      }),
    ).toEqual({ ok: false, problem: "not-found" });
  });

  it("lets only admins create, rotate or delete", async () => {
    const created = await createClient(h.auth, first, {
      name: "Guarded",
      kind: "confidential",
      redirectUris: [redirectUri],
    });
    if (!created.ok) throw new Error(created.problem);
    const input = { name: "Mine", kind: "public" as const, redirectUris: [redirectUri] };
    expect((await createClient(h.auth, user, input)).ok).toBe(false);
    expect((await rotateClientSecret(h.auth, user, created.value.clientId)).ok).toBe(false);
    expect((await deleteClient(h.auth, user, created.value.clientId)).ok).toBe(false);
    const edit = { clientId: created.value.clientId, name: "Taken", redirectUris: [redirectUri] };
    expect((await updateClient(h.auth, user, edit)).ok).toBe(false);
    expect((await updateClient(h.auth, new Headers(), edit)).ok).toBe(false);
    const { rows } = await h.sql("select name from oauth_clients where client_id = $1", [
      created.value.clientId,
    ]);
    expect(rows).toEqual([{ name: "Guarded" }]);
    expect((await deleteClient(h.auth, new Headers(), created.value.clientId)).ok).toBe(false);
  });

  it("deletes a client with its consents and tokens; it can't start a sign-in any more", async () => {
    const created = await createClient(h.auth, first, {
      name: "Short-lived",
      kind: "confidential",
      redirectUris: [redirectUri],
    });
    if (!created.ok) throw new Error(created.problem);
    const { clientId, clientSecret = "" } = created.value;
    const { code, verifier } = await codeFor(clientId);
    expect((await redeem(clientId, clientSecret, code, verifier)).status).toBe(200);

    expect(await deleteClient(h.auth, second, clientId)).toEqual({ ok: true, value: null });
    for (const table of ["oauth_consents", "oauth_access_tokens", "oauth_refresh_tokens"]) {
      const { rows } = await h.sql(`select 1 from ${table} where client_id = $1`, [clientId]);
      expect(rows).toEqual([]);
    }
    const authorize = await ada.request(
      "GET",
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "openid",
        code_challenge: createHash("sha256").update("x").digest("base64url"),
        code_challenge_method: "S256",
      })}`,
    );
    expect(authorize.headers.get("location") ?? "").not.toMatch(/[?&]code=/);
    expect(await deleteClient(h.auth, second, clientId)).toEqual({
      ok: false,
      problem: "not-found",
    });
  });
});

describe("http:// redirect URIs", () => {
  it("are refused in production", () => {
    expect(allowInsecureRedirectUri({ isProduction: true })).toBeUndefined();
  });

  it("are allowed while developing on this machine and the demo hosts only", () => {
    const allowed = allowInsecureRedirectUri({ isProduction: false });
    if (!allowed) throw new Error("expected a check in development");
    for (const uri of [
      "http://localhost:5173/cb",
      "http://127.0.0.1/cb",
      "http://[::1]:3000/cb",
      "http://app.localtest.me:3001/cb",
    ]) {
      expect(allowed(new URL(uri)), uri).toBe(true);
    }
    for (const uri of [
      "http://192.168.1.5/cb",
      "http://example.com/cb",
      "http://localhost.evil.com/cb",
      "http://localtest.me.evil.com/cb",
    ]) {
      expect(allowed(new URL(uri)), uri).toBe(false);
    }
  });
});

describe("self-registered clients on the admin screen", () => {
  it("disables and enables a client that registered itself, and leaves an admin-made one to the plugin", async () => {
    const h = await createHarness();
    const discovered = "https://agent.example.com/oauth/client.json";
    await h.sql(
      "insert into oauth_clients (client_id, client_discovery_id, reference_id, redirect_uris) values ($1, 'cimd', null, '{}'), ('registered', null, null, '{}'), ('admin-made', null, 'admins', '{}')",
      [discovered],
    );
    const disabled = async (clientId: string) =>
      (
        (await h.sql("select disabled from oauth_clients where client_id = $1", [clientId]))
          .rows[0] as { disabled: boolean }
      ).disabled;

    expect(await setSelfRegisteredClientDisabledByAdmin(h.database, discovered, true)).toEqual({
      ok: true,
      value: { disabled: true },
    });
    expect(await disabled(discovered)).toBe(true);
    expect(await setSelfRegisteredClientDisabledByAdmin(h.database, discovered, false)).toEqual({
      ok: true,
      value: { disabled: false },
    });
    expect(await disabled(discovered)).toBe(false);
    expect(await setSelfRegisteredClientDisabledByAdmin(h.database, "registered", true)).toEqual({
      ok: true,
      value: { disabled: true },
    });
    expect(await disabled("registered")).toBe(true);
    expect(await setSelfRegisteredClientDisabledByAdmin(h.database, "admin-made", true)).toEqual({
      ok: false,
      problem: "not-found",
    });
    expect(await disabled("admin-made")).toBe(false);
  });
});

describe("registration tokens on the admin screen", () => {
  it("takes a name, a lifetime from the list, and a number of clients from 1 to 1000", () => {
    const parse = (values: Record<string, string>) =>
      parseForm(CreateRegistrationTokenSchema, {
        name: "Team agents",
        lifetime: "7",
        maxRegistrations: "25",
        ...values,
      });
    expect(parse({})).toEqual({
      ok: true,
      value: { name: "Team agents", lifetime: 7, maxRegistrations: 25 },
    });
    expect(parse({ name: " " })).toMatchObject({ ok: false, errors: { name: expect.any(String) } });
    expect(parse({ lifetime: "365" })).toMatchObject({
      ok: false,
      errors: { lifetime: "Choose how long it lasts." },
    });
    for (const maxRegistrations of ["0", "1001", "2.5", "-1", "ten", ""]) {
      expect(parse({ maxRegistrations }), maxRegistrations).toMatchObject({
        ok: false,
        errors: { maxRegistrations: "A number from 1 to 1000." },
      });
    }
  });

  it("stores a token's hash only, shows the token once, and revokes it", async () => {
    const h = await createHarness();
    const now = new Date("2026-11-29T12:00:00Z");
    const created = await createRegistrationToken(
      h.database,
      { name: "Team agents", lifetime: 7, maxRegistrations: 25 },
      now,
    );
    expect(created).toMatchObject({ name: "Team agents", expiresAt: "2026-12-06T12:00:00.000Z" });
    const { rows } = await h.sql("select id, token_hash from client_registration_tokens");
    const row = rows[0] as { id: string; token_hash: string };
    expect(row.token_hash).toBe(registrationTokenHash(created.token));
    expect(row.token_hash).not.toContain(created.token);

    expect(await revokeRegistrationToken(h.database, row.id)).toBe(true);
    expect(await revokeRegistrationToken(h.database, row.id)).toBe(false);
  });

  it("says whether a token still registers clients", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    const token = {
      id: "t",
      name: "Agents",
      maxRegistrations: 2,
      registrations: 1,
      expiresAt: new Date("2026-12-01T00:00:00Z"),
      lastUsedAt: null,
      createdAt: now,
    };
    expect(toRegistrationTokenRow(token, now)).toEqual({
      id: "t",
      name: "Agents",
      registrations: 1,
      maxRegistrations: 2,
      status: "active",
      expiresAt: "2026-12-01T00:00:00.000Z",
      lastUsedAt: null,
    });
    expect(toRegistrationTokenRow({ ...token, registrations: 2 }, now).status).toBe("used-up");
    expect(toRegistrationTokenRow({ ...token, expiresAt: now }, now).status).toBe("expired");
  });
});
