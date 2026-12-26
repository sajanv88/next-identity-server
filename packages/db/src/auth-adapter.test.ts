// Runs a real Better Auth instance, with every plugin the app uses, against a fresh PGlite
// database migrated with our committed migrations. If a table or column doesn't match what
// Better Auth or a plugin writes, these fail here instead of on the first request in the app.

import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { scim } from "@better-auth/scim";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { admin, jwt, magicLink, twoFactor } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuthAdapter } from "./auth-adapter";
import { getOAuthClientPublicInfo, listOAuthClients } from "./queries/oauth-clients";
import { getUserSecurityByEmail } from "./queries/users";
import {
  jwks,
  oauthClients,
  passkeys,
  rateLimits,
  scimGroupMembers,
  scimManagedCredentials,
  scimUsers,
  ssoProviders,
  twoFactors,
  users,
  verifications,
} from "./schema";
import { createTestDb } from "./testing/pglite";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

const baseURL = "http://localhost:3000";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const email = "ada@example.com";
const password = "correct horse battery staple";

type Defined<T> = { [K in keyof T]-?: Exclude<T[K], undefined> };

// As the app's directorySync: managed connections are on, so their tables are in the schema,
// which the plugin's type leaves optional.
function directorySync() {
  const plugin = scim({
    connections: [],
    managedConnections: { credentialHashSecret: "scim-test-secret-that-is-at-least-32-characters" },
  });
  return plugin as Omit<typeof plugin, "schema"> & {
    schema: Defined<NonNullable<typeof plugin.schema>>;
  };
}

function createAuth(db: TestDb, sentLinks: string[]) {
  return betterAuth({
    baseURL,
    secret: "test-secret-that-is-at-least-32-characters-long",
    database: createAuthAdapter(db),
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: { enabled: true },
    user: {
      additionalFields: {
        role: { type: "string", input: false, required: false, defaultValue: "user" },
        twoFactorRequired: {
          type: "boolean",
          input: false,
          required: false,
          defaultValue: false,
        },
        locale: { type: "string", input: false, required: false },
      },
    },
    session: {
      additionalFields: {
        ssoProviderId: { type: "string", input: false, required: false },
        authMethods: { type: "string", input: false, required: false },
      },
    },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 100 },
    disabledPaths: ["/token"],
    plugins: [
      magicLink({
        sendMagicLink: async ({ url }) => {
          sentLinks.push(url);
        },
      }),
      twoFactor(),
      admin({ adminRoles: ["admin"], defaultRole: "user" }),
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        loginPage: "/login",
        consentPage: "/consent",
        // As in the app: only admins manage clients. `role` comes from the users table.
        clientPrivileges: ({ user }) => (user as { role?: string }).role === "admin",
        // As in local dev: plain http redirects only for the *.localtest.me demo hosts.
        allowInsecureRedirectUri: (url) => url.hostname.endsWith(".localtest.me"),
      }),
      passkey({ rpID: "localhost", origin: baseURL }),
      sso({
        providersLimit: (user) => ((user as { role?: string }).role === "admin" ? 100 : 0),
        domainVerification: { enabled: true },
        schema: {
          ssoProvider: {
            additionalFields: {
              name: { type: "string", required: true },
              disabled: { type: "boolean", required: false, defaultValue: false },
              enforced: { type: "boolean", required: false, defaultValue: false },
              allowSignUp: { type: "boolean", required: false, defaultValue: true },
              testUntil: { type: "date", required: false },
              enabledAt: { type: "date", required: false },
              addedFromSetup: { type: "boolean", required: false, defaultValue: false },
            },
          },
        },
      }),
      directorySync(),
    ],
  });
}

describe("Better Auth on the @repo/db schema", () => {
  let db: TestDb;
  let auth: ReturnType<typeof createAuth>;
  const sentLinks: string[] = [];
  let cookie = "";

  beforeAll(async () => {
    db = await createTestDb();
    auth = createAuth(db, sentLinks);
  });

  it("refuses to start without uuid ids", async () => {
    const instance = betterAuth({
      baseURL,
      secret: "test-secret-that-is-at-least-32-characters-long",
      database: createAuthAdapter(db),
      emailAndPassword: { enabled: true },
    });
    await expect(instance.api.getSession({ headers: new Headers() })).rejects.toThrow(/generateId/);
  });

  it("signs up with a uuid id and the default role", async () => {
    const { user } = await auth.api.signUpEmail({ body: { email, password, name: "Ada" } });
    expect(user.id).toMatch(uuid);
    expect(await getUserSecurityByEmail(db, email)).toMatchObject({
      id: user.id,
      role: "user",
      twoFactorEnabled: false,
      locale: null,
    });
  });

  it("signs in over HTTP, creates a session and counts the request in rate_limits", async () => {
    const response = await auth.handler(
      new Request(`${baseURL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseURL },
        body: JSON.stringify({ email, password }),
      }),
    );
    expect(response.status).toBe(200);
    cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toMatch(/session_token=/);

    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.session.id).toMatch(uuid);
    expect(session?.session.ssoProviderId).toBeFalsy();
    expect(await db.select().from(rateLimits)).not.toHaveLength(0);
  });

  it("enables two-factor (two_factors row, flag set only after verification)", async () => {
    const result = await auth.api.enableTwoFactor({
      body: { password },
      headers: new Headers({ cookie }),
    });
    if (result.method !== "totp")
      throw new Error(`expected a TOTP enrolment, got ${result.method}`);
    expect(result.totpURI).toMatch(/^otpauth:\/\/totp\//);
    expect(await db.select().from(twoFactors)).toHaveLength(1);
    expect(await getUserSecurityByEmail(db, email)).toMatchObject({ twoFactorEnabled: false });
  });

  it("keeps passkeys in passkeys: a registration challenge, then list, rename and delete", async () => {
    const options = await auth.api.generatePasskeyRegistrationOptions({
      headers: new Headers({ cookie }),
    });
    expect(options.challenge).toBeTruthy();
    const challenges = await db.select({ value: verifications.value }).from(verifications);
    expect(challenges.some(({ value }) => value.includes(options.challenge))).toBe(true);

    const ada = await getUserSecurityByEmail(db, email);
    await db.insert(passkeys).values({
      userId: ada?.id ?? "",
      publicKey: "cHVibGljLWtleQ",
      credentialID: "credential-1",
      counter: 0,
      deviceType: "multiDevice",
      backedUp: true,
      aaguid: "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
    });
    const [listed] = await auth.api.listPasskeys({ headers: new Headers({ cookie }) });
    expect(listed).toMatchObject({ credentialID: "credential-1", backedUp: true });

    await auth.api.updatePasskey({
      body: { id: listed?.id ?? "", name: "Laptop" },
      headers: new Headers({ cookie }),
    });
    expect((await db.select({ name: passkeys.name }).from(passkeys))[0]).toEqual({
      name: "Laptop",
    });

    await auth.api.deletePasskey({
      body: { id: listed?.id ?? "" },
      headers: new Headers({ cookie }),
    });
    expect(await db.select().from(passkeys)).toHaveLength(0);
  });

  it("stores a magic-link token in verifications", async () => {
    await auth.api.signInMagicLink({ body: { email }, headers: new Headers() });
    expect(sentLinks).toHaveLength(1);
    expect(await db.select().from(verifications)).not.toHaveLength(0);
  });

  it("creates and serves a signing key from jwks", async () => {
    const keys = await auth.api.getJwks();
    expect(keys.keys.length).toBeGreaterThan(0);
    expect(await db.select().from(jwks)).toHaveLength(1);
  });

  const clientBody = {
    client_name: "Example client",
    redirect_uris: ["http://app.localtest.me:3001/oidc/callback"],
    token_endpoint_auth_method: "client_secret_basic",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code" as const],
  };

  it("refuses to create an OAuth client for a non-admin session", async () => {
    await expect(
      auth.api.adminCreateOAuthClient({ body: clientBody, headers: new Headers({ cookie }) }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  const providerBody = {
    providerId: "acme",
    issuer: "https://idp.acme.example",
    domain: "acme.example",
    name: "Acme",
    oidcConfig: {
      clientId: "acme-client",
      clientSecret: "acme-secret",
      skipDiscovery: true,
      authorizationEndpoint: "https://idp.acme.example/authorize",
      tokenEndpoint: "https://idp.acme.example/token",
      jwksEndpoint: "https://idp.acme.example/jwks",
    },
  };

  it("refuses to register an SSO provider for a non-admin session", async () => {
    await expect(
      auth.api.registerSSOProvider({ body: providerBody, headers: new Headers({ cookie }) }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await db.select().from(ssoProviders)).toHaveLength(0);
  });

  it("creates an OAuth client for an admin, with a hashed secret, visible to the queries", async () => {
    await db.update(users).set({ role: "admin" }).where(eq(users.email, email));
    const created = await auth.api.adminCreateOAuthClient({
      body: clientBody,
      headers: new Headers({ cookie }),
    });
    expect(created.client_id).toBeTruthy();
    expect(created.client_secret).toBeTruthy();

    const [row] = await db
      .select({ secret: oauthClients.clientSecret })
      .from(oauthClients)
      .where(eq(oauthClients.clientId, created.client_id));
    expect(row?.secret).toBeTruthy();
    expect(row?.secret).not.toBe(created.client_secret);

    expect((await listOAuthClients(db)).map((c) => c.clientId)).toContain(created.client_id);
    expect(await getOAuthClientPublicInfo(db, created.client_id)).toMatchObject({
      name: "Example client",
      disabled: false,
    });
  });

  it("registers an SSO provider for an admin into sso_providers, its domain unverified", async () => {
    const registered = await auth.api.registerSSOProvider({
      body: providerBody,
      headers: new Headers({ cookie }),
    });
    expect(registered).toMatchObject({ providerId: "acme", domainVerified: false });
    expect(registered.domainVerificationToken).toBeTruthy();

    const [row] = await db.select().from(ssoProviders);
    expect(row).toMatchObject({
      providerId: "acme",
      issuer: "https://idp.acme.example",
      domain: "acme.example",
      domainVerified: false,
      name: "Acme",
      disabled: false,
      enforced: false,
      allowSignUp: true,
      testUntil: null,
      enabledAt: null,
      addedFromSetup: false,
    });
    expect(row?.id).toMatch(uuid);
    expect(JSON.parse(row?.oidcConfig ?? "{}")).toMatchObject({ clientId: "acme-client" });
    expect(await db.select().from(verifications)).not.toHaveLength(0);
  });

  describe("the admin plugin", () => {
    const graceEmail = "grace@example.com";
    let grace = "";
    // From a new client IP each time, so Better Auth's sign-in rate limit (3 in 10 seconds per
    // IP) doesn't answer instead of the plugin.
    let client = 0;
    const signIn = (who: string) =>
      auth.handler(
        new Request(`${baseURL}/api/auth/sign-in/email`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: baseURL,
            "x-forwarded-for": `198.51.100.${++client}`,
          },
          body: JSON.stringify({ email: who, password }),
        }),
      );
    const asAdmin = () => new Headers({ cookie });

    beforeAll(async () => {
      const { user } = await auth.api.signUpEmail({
        body: { email: graceEmail, password, name: "Grace" },
      });
      grace = user.id;
    });

    it("lists users and changes a role within the enum", async () => {
      const listed = await auth.api.listUsers({ query: {}, headers: asAdmin() });
      expect(listed.users.map((u) => u.email).sort()).toEqual([email, graceEmail]);

      await auth.api.setRole({ body: { userId: grace, role: "admin" }, headers: asAdmin() });
      expect(await getUserSecurityByEmail(db, graceEmail)).toMatchObject({ role: "admin" });
      await auth.api.setRole({ body: { userId: grace, role: "user" }, headers: asAdmin() });
      expect(await getUserSecurityByEmail(db, graceEmail)).toMatchObject({ role: "user" });
    });

    it("bans into the banned columns, refuses the banned user's sign-in, and unbans", async () => {
      expect((await signIn(graceEmail)).status).toBe(200);
      await auth.api.banUser({
        body: { userId: grace, banReason: "testing", banExpiresIn: 60 * 60 },
        headers: asAdmin(),
      });
      const [row] = await db
        .select({ banned: users.banned, reason: users.banReason, until: users.banExpires })
        .from(users)
        .where(eq(users.id, grace));
      expect(row).toMatchObject({ banned: true, reason: "testing" });
      expect(row?.until).toBeInstanceOf(Date);

      const refused = await signIn(graceEmail);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "BANNED_USER" });

      await auth.api.unbanUser({ body: { userId: grace }, headers: asAdmin() });
      expect((await signIn(graceEmail)).status).toBe(200);
    });

    it("removes a user, and their passkeys with them", async () => {
      await db.insert(passkeys).values({
        userId: grace,
        publicKey: "cHVibGljLWtleQ",
        credentialID: "credential-grace",
        counter: 0,
        deviceType: "singleDevice",
        backedUp: false,
      });
      await auth.api.removeUser({ body: { userId: grace }, headers: asAdmin() });
      expect(await getUserSecurityByEmail(db, graceEmail)).toBeUndefined();
      expect(await db.select().from(passkeys).where(eq(passkeys.userId, grace))).toHaveLength(0);
    });
  });

  describe("the SCIM plugin", () => {
    const organization = "8b0c3f8e-2d4e-4b8a-9f5e-1c2d3e4f5a6b";
    let token = "";
    let linus = "";
    const scimRequest = (path: string, method: string, body?: unknown) =>
      auth.handler(
        new Request(`${baseURL}/api/auth/scim/v2${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/scim+json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );

    beforeAll(async () => {
      const made = await auth.api.createSCIMManagedConnection({
        body: {
          creationRequestId: crypto.randomUUID(),
          provisioningDomainId: organization,
          actorId: "test",
          scopes: ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"],
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      });
      token = made.token;
    });

    it("keeps a connection's token as a digest only", async () => {
      const [credential] = await db.select().from(scimManagedCredentials);
      expect(credential?.tokenDigest).toBeTruthy();
      expect(credential?.tokenDigest).not.toContain(token);
    });

    it("provisions a user, deactivates it, and adds it to a group", async () => {
      const created = await scimRequest("/Users", "POST", {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: "linus@example.org",
        name: { givenName: "Linus", familyName: "Torvalds" },
        emails: [{ value: "linus@example.org", primary: true, type: "work" }],
        active: true,
      });
      expect(created.status).toBe(201);
      const user = (await created.json()) as { id: string };
      const [row] = await db.select().from(scimUsers).where(eq(scimUsers.id, user.id));
      expect(row).toMatchObject({ provisioningDomainId: organization, active: true });
      linus = row?.userId ?? "";
      expect(linus).toMatch(uuid);

      const patched = await scimRequest(`/Users/${user.id}`, "PATCH", {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [{ op: "replace", value: { active: false } }],
      });
      expect(patched.status).toBe(200);
      expect((await db.select().from(scimUsers).where(eq(scimUsers.id, user.id)))[0]?.active).toBe(
        false,
      );

      const group = await scimRequest("/Groups", "POST", {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
        displayName: "Kernel",
        members: [{ value: user.id }],
      });
      expect(group.status).toBe(201);
      expect(await db.select().from(scimGroupMembers)).toHaveLength(1);
    });

    it("removes a provisioned user's SCIM rows with the account", async () => {
      await auth.api.removeUser({ body: { userId: linus }, headers: new Headers({ cookie }) });
      expect(await db.select().from(scimUsers).where(eq(scimUsers.userId, linus))).toHaveLength(0);
      expect(await db.select().from(scimGroupMembers)).toHaveLength(0);
    });
  });
});
