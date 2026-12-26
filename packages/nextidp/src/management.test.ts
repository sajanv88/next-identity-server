// nextidp/management against a fake management API, in front of the fake auth server: the
// tokens it asks for, what it sends, what it makes of each answer, and the NestJS provider.
import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_CLIENT_ID,
  API_CLIENT_SECRET,
  type FakeIssuer,
  fakeIssuer,
  ISSUER,
} from "../test/fake-issuer.js";
import { isIdpError } from "./errors.js";
import {
  isManagementError,
  MANAGEMENT_SCOPES,
  type ManagedRequest,
  type ManagementOptions,
  management,
  ORGANIZATION_SCOPES,
  type Organization,
} from "./management.js";
import { IdpModule, MANAGEMENT } from "./nestjs.js";

const API = `${ISSUER}/api/auth/management`;
const USER_ID = "6f1c1a1e-2b3c-4d5e-8f90-123456789abc";
const ORG_ID = "0b6d7e3a-1c2d-4e5f-9a8b-7c6d5e4f3a2b";

type Call = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  token: string;
  actingUser: string | null;
};

let issuer: FakeIssuer;
let calls: Call[];
/** The answer the fake API gives next, by path; otherwise its usual one. */
let answers: Map<string, { status: number; body: unknown }[]>;
/** Tokens the fake API refuses with 401. */
let refused: Set<string>;
let unreachable: boolean;
const realFetch = globalThis.fetch;

const pending = (overrides: Partial<ManagedRequest> = {}): ManagedRequest => ({
  id: "req-1",
  action: "user.disable",
  userId: USER_ID,
  status: "pending",
  until: null,
  note: null,
  problem: null,
  createdAt: "2026-12-04T12:00:00.000Z",
  expiresAt: "2026-12-11T12:00:00.000Z",
  decidedAt: null,
  ...overrides,
});

const acme = (overrides: Partial<Organization> = {}): Organization => ({
  id: ORG_ID,
  name: "Acme",
  domains: [
    {
      domain: "acme.example",
      verified: false,
      record: { name: "_next-identity.acme.example", value: "next-identity-domain=abc" },
    },
  ],
  requireSso: false,
  requireTwoFactor: false,
  createdAt: "2026-12-19T12:00:00.000Z",
  ...overrides,
});

const SCIM_URL = `${ISSUER}/api/auth/scim/v2`;
const GROUP_ID = "3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a99";
const engineering = {
  id: GROUP_ID,
  name: "Engineering",
  externalId: "ext-engineering",
  members: 3,
  createdAt: "2026-12-24T10:00:00.000Z",
  updatedAt: "2026-12-24T10:00:00.000Z",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fakeManagement(request: Request): Promise<Response> {
  if (unreachable) throw new TypeError("fetch failed");
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/auth/management".length);
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const text = request.method === "GET" ? "" : await request.text();
  calls.push({
    method: request.method,
    path,
    query: url.searchParams,
    body: text ? JSON.parse(text) : undefined,
    token,
    actingUser: request.headers.get("x-acting-user"),
  });
  if (refused.has(token)) return json({ error: "invalid_token" }, 401);
  const queued = answers.get(path)?.shift();
  if (queued) return json(queued.body, queued.status);
  if (path === "/users") {
    return json({ user: { id: USER_ID, email: url.searchParams.get("email"), status: "active" } });
  }
  if (path.startsWith("/requests/")) return json({ request: pending({ id: path.slice(10) }) });
  if (path === "/requests") return json({ requests: [pending()], page: 1, pageCount: 1, total: 1 });
  if (path.startsWith("/organizations")) {
    const account = { id: USER_ID, email: "ada@acme.example", status: "active" };
    if (path === "/organizations") return json({ organization: acme() }, 201);
    if (path.endsWith("/verify-domains")) return json({ organization: acme(), missing: [] });
    if (path.endsWith("/delete")) return json({ deleted: true });
    if (path.endsWith("/setup-link/end")) return json({ ended: 2 });
    if (path.endsWith("/setup-link")) {
      return json(
        { url: `${ISSUER}/setup?token=nsl_x`, expiresAt: "2026-12-21T10:00:00.000Z" },
        201,
      );
    }
    if (path.endsWith("/settings")) {
      return json({ organization: { ...acme(), requireSso: true, requireTwoFactor: true } });
    }
    if (path.endsWith("/accounts")) {
      return json({ accounts: [account], page: 1, pageCount: 1, total: 1 });
    }
    if (path.endsWith("/scim/token/revoke")) return json({ revoked: true });
    if (path.endsWith("/scim/token")) {
      return json({ url: SCIM_URL, token: "scim_x", expiresAt: "2027-12-26T10:00:00.000Z" }, 201);
    }
    if (path.endsWith("/scim")) return json({ url: SCIM_URL, token: null });
    if (path.endsWith("/members")) {
      return json({ group: engineering, accounts: [account], page: 1, pageCount: 1, total: 1 });
    }
    if (path.endsWith("/groups")) {
      return path.includes("/accounts/")
        ? json({ groups: [engineering] })
        : json({ groups: [engineering], page: 1, pageCount: 1, total: 1 });
    }
    if (path.includes("/accounts")) return json({ account });
    return json({ organization: acme() });
  }
  return json({ request: pending() }, 202);
}

beforeEach(async () => {
  issuer = await fakeIssuer();
  calls = [];
  answers = new Map();
  refused = new Set();
  unreachable = false;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(API)) return fakeManagement(new Request(input, init));
    return url.startsWith(ISSUER) ? issuer.fetch(input, init) : realFetch(input, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const settings: ManagementOptions = {
  issuer: ISSUER,
  clientId: API_CLIENT_ID,
  clientSecret: API_CLIENT_SECRET,
  env: {},
};

const tokenRequests = () =>
  issuer
    .calls("/token")
    .map((call) => new URLSearchParams(call.body))
    .filter((form) => form.get("grant_type") === "client_credentials");

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("It succeeded.");
}

describe("management", () => {
  it("looks an account up with a token for the read scope, for the management API", async () => {
    const accounts = management(settings);
    const user = await accounts.findUser({ email: "ada@example.com" });
    expect(user).toMatchObject({ id: USER_ID, email: "ada@example.com" });
    const [asked] = tokenRequests();
    expect(asked?.get("scope")).toBe(MANAGEMENT_SCOPES.read);
    expect(asked?.get("resource")).toBe(API);
    expect(calls[0]).toMatchObject({ method: "GET", path: "/users" });
    expect(calls[0]?.query.get("email")).toBe("ada@example.com");

    answers.set("/users", [{ status: 404, body: { error: "not_found" } }]);
    expect(await accounts.findUser({ id: USER_ID })).toBeUndefined();
    // One token for both calls: it's kept.
    expect(tokenRequests()).toHaveLength(1);
  });

  it("asks for changes with the manage scope, and gets back a request that waits", async () => {
    const accounts = management(settings);
    const until = new Date("2027-01-03T00:00:00Z");
    const request = await accounts.disable(USER_ID, { until, reason: "Chargeback" });
    expect(request.status).toBe("pending");
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/users/disable",
      body: { userId: USER_ID, until: until.toISOString(), reason: "Chargeback" },
    });
    await accounts.signOut(USER_ID);
    await accounts.enable(USER_ID);
    expect(calls.map((call) => [call.path, call.body])).toEqual([
      ["/users/disable", { userId: USER_ID, until: until.toISOString(), reason: "Chargeback" }],
      ["/users/sign-out", { userId: USER_ID }],
      ["/users/enable", { userId: USER_ID }],
    ]);
    expect(tokenRequests().map((form) => form.get("scope"))).toEqual([MANAGEMENT_SCOPES.manage]);
    await expect(accounts.disable(USER_ID, { until: "tomorrow" })).rejects.toMatchObject({
      code: "misconfigured",
    });
  });

  it("checks back on one request, or lists them by status, account and time", async () => {
    const accounts = management(settings);
    expect(await accounts.request("req-9")).toMatchObject({ id: "req-9", status: "pending" });
    answers.set("/requests/gone", [{ status: 404, body: { error: "not_found" } }]);
    expect(await accounts.request("gone")).toBeUndefined();

    const page = await accounts.requests({
      status: "approved",
      userId: USER_ID,
      since: new Date("2026-12-01T00:00:00Z"),
      page: 2,
    });
    expect(page).toMatchObject({ page: 1, total: 1 });
    const listed = calls.at(-1);
    expect(listed?.path).toBe("/requests");
    expect(Object.fromEntries(listed?.query ?? [])).toEqual({
      status: "approved",
      userId: USER_ID,
      since: "2026-12-01T00:00:00.000Z",
      page: "2",
    });
    await accounts.requests();
    expect(calls.at(-1)?.query.toString()).toBe("");
  });

  it("names what the API refused, without the token", async () => {
    const accounts = management(settings);
    answers.set("/users/enable", [
      {
        status: 409,
        body: { error: "disabled_by_admin", error_description: "An admin disabled it." },
      },
    ]);
    const error = await failure(accounts.enable(USER_ID));
    expect(isManagementError(error)).toBe(true);
    expect(isIdpError(error)).toBe(true);
    expect(error).toMatchObject({
      code: "management_refused",
      refusal: "disabled_by_admin",
      status: 409,
    });
    expect(String((error as Error).message)).toContain("An admin disabled it.");
    expect(String((error as Error).message)).not.toContain(calls[0]?.token ?? "?");

    answers.set("/users/sign-out", [{ status: 429, body: { error: "too_many_pending" } }]);
    expect(await failure(accounts.signOut(USER_ID))).toMatchObject({
      refusal: "too_many_pending",
    });
  });

  it("renews a token the API refuses, once", async () => {
    const accounts = management(settings);
    await accounts.signOut(USER_ID);
    refused.add(calls[0]?.token ?? "");
    await accounts.signOut(USER_ID);
    expect(tokenRequests()).toHaveLength(2);
    expect(calls.at(-1)?.token).not.toBe(calls[0]?.token);

    // Refused again with the new one: the API's answer, not a loop.
    refused.add(calls.at(-1)?.token ?? "");
    const original = issuer.fetch;
    let next = "";
    issuer.fetch = async (input, init) => {
      const response = await original(input, init);
      const body = (await response.clone().json()) as { access_token?: string };
      next = body.access_token ?? next;
      if (next) refused.add(next);
      return response;
    };
    expect(await failure(accounts.signOut(USER_ID))).toMatchObject({ refusal: "invalid_token" });
  });

  it("says so when the API doesn't answer, and when a setting is missing", async () => {
    const accounts = management(settings);
    await accounts.findUser({ id: USER_ID });
    unreachable = true;
    expect(await failure(accounts.findUser({ id: USER_ID }))).toMatchObject({
      code: "management_unavailable",
    });

    const noSecret = management({ issuer: ISSUER, clientId: API_CLIENT_ID, env: {} });
    expect(await failure(noSecret.findUser({ id: USER_ID }))).toMatchObject({
      code: "misconfigured",
    });
    expect(
      await failure(management({ ...settings, url: "ftp://x" }).enable(USER_ID)),
    ).toMatchObject({ code: "misconfigured" });
  });

  it("is provided to NestJS under MANAGEMENT, with the module's settings", async () => {
    class AppModule {}
    Module({ imports: [IdpModule.forRoot(settings, { management: true, protectAll: false })] })(
      AppModule,
    );
    const app = await NestFactory.createApplicationContext(AppModule, { logger: false });
    try {
      const accounts = app.get<ReturnType<typeof management>>(MANAGEMENT);
      expect(await accounts.request("req-2")).toMatchObject({ id: "req-2" });
    } finally {
      await app.close();
    }

    class AsyncModule {}
    Module({
      imports: [
        IdpModule.forRootAsync({
          useFactory: () => settings,
          management: true,
          protectAll: false,
        }),
      ],
    })(AsyncModule);
    const later = await NestFactory.createApplicationContext(AsyncModule, { logger: false });
    try {
      const accounts = later.get<ReturnType<typeof management>>(MANAGEMENT);
      expect(await accounts.findUser({ email: "ada@example.com" })).toMatchObject({
        id: USER_ID,
      });
    } finally {
      await later.close();
    }
  });
});

describe("management's organizations", () => {
  it("manages the platform's organizations with the manage scope, naming who asked", async () => {
    const { organizations } = management(settings);
    const made = await organizations.create(
      { id: ORG_ID, name: "Acme", domains: ["acme.example"] },
      { actingUser: "platform-user-7" },
    );
    expect(made.domains[0]?.record.name).toBe("_next-identity.acme.example");
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/organizations",
      body: { id: ORG_ID, name: "Acme", domains: ["acme.example"] },
      actingUser: "platform-user-7",
    });

    await organizations.rename(ORG_ID, "Acme Inc.");
    await organizations.setDomains(ORG_ID, ["acme.example", "acme.test"]);
    expect(await organizations.verifyDomains(ORG_ID)).toMatchObject({ missing: [] });
    expect(await organizations.get(ORG_ID)).toMatchObject({ id: ORG_ID });
    expect(
      await organizations.settings(ORG_ID, { requireSso: true, requireTwoFactor: true }),
    ).toMatchObject({ requireSso: true, requireTwoFactor: true });
    expect(await organizations.setupLink(ORG_ID, { actingUser: "platform-user-7" })).toEqual({
      url: `${ISSUER}/setup?token=nsl_x`,
      expiresAt: "2026-12-21T10:00:00.000Z",
    });
    expect(await organizations.endSetupLinks(ORG_ID)).toBe(2);
    expect(await organizations.delete(ORG_ID)).toBe(true);
    expect(calls.slice(1).map((call) => [call.method, call.path, call.body])).toEqual([
      ["POST", `/organizations/${ORG_ID}/rename`, { name: "Acme Inc." }],
      ["POST", `/organizations/${ORG_ID}/domains`, { domains: ["acme.example", "acme.test"] }],
      ["POST", `/organizations/${ORG_ID}/verify-domains`, {}],
      ["GET", `/organizations/${ORG_ID}`, undefined],
      ["POST", `/organizations/${ORG_ID}/settings`, { requireSso: true, requireTwoFactor: true }],
      ["POST", `/organizations/${ORG_ID}/setup-link`, {}],
      ["POST", `/organizations/${ORG_ID}/setup-link/end`, {}],
      ["POST", `/organizations/${ORG_ID}/delete`, {}],
    ]);
    expect(calls[1]?.actingUser).toBeNull();
    expect(tokenRequests().map((form) => form.get("scope"))).toEqual([ORGANIZATION_SCOPES.manage]);

    // A link that offers directory sync needs the directory scope in the same token.
    await organizations.setupLink(ORG_ID, { directorySync: true });
    expect(tokenRequests().at(-1)?.get("scope")?.split(" ").sort()).toEqual([
      ORGANIZATION_SCOPES.directory,
      ORGANIZATION_SCOPES.manage,
    ]);
  });

  it("answers none for an organization or account it doesn't have", async () => {
    const { organizations } = management(settings);
    const missing = { status: 404, body: { error: "not_found" } };
    answers.set(`/organizations/${ORG_ID}`, [missing]);
    expect(await organizations.get(ORG_ID)).toBeUndefined();
    answers.set(`/organizations/${ORG_ID}/delete`, [missing]);
    expect(await organizations.delete(ORG_ID)).toBe(false);
    answers.set(`/organizations/${ORG_ID}/accounts/lookup`, [missing]);
    expect(await organizations.findAccount(ORG_ID, { email: "bo@elsewhere.example" })).toBe(
      undefined,
    );
    answers.set(`/organizations/${ORG_ID}/accounts`, [missing]);
    expect(await failure(organizations.accounts(ORG_ID))).toMatchObject({ refusal: "not_found" });
  });

  it("acts on managed accounts at once, with the accounts scope", async () => {
    const { organizations } = management(settings);
    const until = new Date("2027-01-03T00:00:00Z");
    const page = await organizations.accounts(ORG_ID, { page: 2 });
    expect(page.accounts[0]?.email).toBe("ada@acme.example");
    expect(calls[0]?.query.get("page")).toBe("2");
    expect(await organizations.findAccount(ORG_ID, { id: USER_ID })).toMatchObject({
      id: USER_ID,
    });
    expect(calls[1]?.query.get("id")).toBe(USER_ID);

    const acting = { actingUser: "platform-user-7" };
    await organizations.signOut(ORG_ID, USER_ID, acting);
    await organizations.disable(ORG_ID, USER_ID, { until, reason: "Left", ...acting });
    await organizations.enable(ORG_ID, USER_ID, acting);
    expect(await organizations.resetTwoFactor(ORG_ID, USER_ID, acting)).toMatchObject({
      status: "active",
    });
    expect(calls.slice(2).map((call) => [call.path, call.body, call.actingUser])).toEqual([
      [`/organizations/${ORG_ID}/accounts/sign-out`, { userId: USER_ID }, "platform-user-7"],
      [
        `/organizations/${ORG_ID}/accounts/disable`,
        { userId: USER_ID, until: until.toISOString(), reason: "Left" },
        "platform-user-7",
      ],
      [`/organizations/${ORG_ID}/accounts/enable`, { userId: USER_ID }, "platform-user-7"],
      [
        `/organizations/${ORG_ID}/accounts/reset-two-factor`,
        { userId: USER_ID },
        "platform-user-7",
      ],
    ]);
    expect(tokenRequests().map((form) => form.get("scope"))).toEqual([
      ORGANIZATION_SCOPES.accounts,
    ]);
  });

  it("names what the API refused, and refuses an acting user it couldn't send", async () => {
    const { organizations } = management(settings);
    answers.set("/organizations", [
      { status: 403, body: { error: "not_the_platform", error_description: "Not the platform." } },
    ]);
    expect(await failure(organizations.create({ id: ORG_ID, name: "Acme" }))).toMatchObject({
      code: "management_refused",
      refusal: "not_the_platform",
      status: 403,
    });
    answers.set(`/organizations/${ORG_ID}/accounts/enable`, [
      { status: 409, body: { error: "disabled_elsewhere" } },
    ]);
    expect(await failure(organizations.enable(ORG_ID, USER_ID))).toMatchObject({
      refusal: "disabled_elsewhere",
    });
    expect(
      await failure(organizations.signOut(ORG_ID, USER_ID, { actingUser: "ada\r\nx-evil: 1" })),
    ).toMatchObject({ code: "misconfigured" });
    expect(calls.at(-1)?.path).toBe(`/organizations/${ORG_ID}/accounts/enable`);
  });

  it("reads and changes an organization's directory sync, with the directory scope", async () => {
    const { organizations } = management(settings);
    expect(await organizations.directory(ORG_ID)).toEqual({ url: SCIM_URL, token: null });
    expect(await organizations.directoryToken(ORG_ID, { actingUser: "platform-user-7" })).toEqual({
      url: SCIM_URL,
      token: "scim_x",
      expiresAt: "2027-12-26T10:00:00.000Z",
    });
    expect(await organizations.revokeDirectoryToken(ORG_ID)).toBe(true);
    expect(calls.map((call) => [call.method, call.path, call.actingUser])).toEqual([
      ["GET", `/organizations/${ORG_ID}/scim`, null],
      ["POST", `/organizations/${ORG_ID}/scim/token`, "platform-user-7"],
      ["POST", `/organizations/${ORG_ID}/scim/token/revoke`, null],
    ]);
    expect(tokenRequests().map((form) => form.get("scope"))).toEqual([
      ORGANIZATION_SCOPES.directory,
    ]);
    answers.set(`/organizations/${ORG_ID}/scim`, [{ status: 404, body: { error: "not_found" } }]);
    expect(await organizations.directory(ORG_ID)).toBeUndefined();
  });

  it("reads the groups its directory pushed, with the accounts scope", async () => {
    const { organizations } = management(settings);
    const page = await organizations.groups(ORG_ID, { page: 2 });
    expect(page.groups[0]).toEqual(engineering);
    expect(calls[0]).toMatchObject({ path: `/organizations/${ORG_ID}/groups` });
    expect(calls[0]?.query.get("page")).toBe("2");
    const members = await organizations.groupMembers(ORG_ID, GROUP_ID);
    expect(members?.accounts[0]?.email).toBe("ada@acme.example");
    expect(await organizations.accountGroups(ORG_ID, USER_ID)).toEqual([engineering]);
    expect(calls.slice(1).map((call) => call.path)).toEqual([
      `/organizations/${ORG_ID}/groups/${GROUP_ID}/members`,
      `/organizations/${ORG_ID}/accounts/${USER_ID}/groups`,
    ]);
    expect(tokenRequests().map((form) => form.get("scope"))).toEqual([
      ORGANIZATION_SCOPES.accounts,
    ]);

    const missing = { status: 404, body: { error: "not_found" } };
    answers.set(`/organizations/${ORG_ID}/groups/${GROUP_ID}/members`, [missing]);
    expect(await organizations.groupMembers(ORG_ID, GROUP_ID)).toBeUndefined();
    answers.set(`/organizations/${ORG_ID}/accounts/${USER_ID}/groups`, [missing]);
    expect(await organizations.accountGroups(ORG_ID, USER_ID)).toBeUndefined();
    answers.set(`/organizations/${ORG_ID}/groups`, [missing]);
    expect(await failure(organizations.groups(ORG_ID))).toMatchObject({ refusal: "not_found" });
  });

  it("refuses an id that would move the call to another path", async () => {
    const { organizations, request } = management(settings);
    for (const id of ["", ".", ".."]) {
      expect(await failure(organizations.accountGroups(ORG_ID, id))).toMatchObject({
        code: "misconfigured",
      });
      expect(await failure(organizations.groupMembers(id, GROUP_ID))).toMatchObject({
        code: "misconfigured",
      });
      expect(await failure(request(id))).toMatchObject({ code: "misconfigured" });
    }
    expect(calls).toEqual([]);
  });
});
