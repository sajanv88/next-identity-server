// The account picker against the real auth configuration (PGlite), over HTTP: the OAuth
// plugin's prompt=select_account, and what the picker's two choices do.
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import { APP_ORIGIN, BASE_URL, createHarness, linkIn } from "@/shared/auth/test-harness";
import { continueAsSignedIn, signOutForAnotherAccount } from "./server/select";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const redirectUri = `${APP_ORIGIN}/oidc/callback`;

async function setUp(accountPicker: boolean): Promise<[Harness, string]> {
  const h = await createHarness({ accountPicker });
  const admin = h.browser("203.0.113.160");
  await admin.request("POST", "/api/auth/sign-up/email", {
    json: { email: "admin@example.com", password, name: "Admin" },
  });
  await admin.request("GET", linkIn(h.emails.at(-1)));
  await h.sql("update users set role = 'admin' where email = $1", ["admin@example.com"]);
  const { client_id } = await h.auth.api.adminCreateOAuthClient({
    body: { client_name: "Example app", redirect_uris: [redirectUri] },
    headers: new Headers({
      cookie: [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; "),
    }),
  });
  return [h, client_id];
}

async function signedIn(h: Harness, email: string, ip: string): Promise<Browser> {
  const browser = h.browser(ip);
  await browser.request("POST", "/api/auth/sign-up/email", {
    json: { email, password, name: "Ada Lovelace" },
  });
  await browser.request("GET", linkIn(h.emails.at(-1)));
  return browser;
}

function authorizePath(clientId: string, prompt: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid profile email",
    state: "st",
    prompt,
    code_challenge: createHash("sha256").update(randomBytes(16)).digest("base64url"),
    code_challenge_method: "S256",
  });
  return `/api/auth/oauth2/authorize?${query}`;
}

async function locationOf(browser: Browser, path: string): Promise<URL> {
  const response = await browser.request("GET", path);
  return new URL(response.headers.get("location") ?? "", BASE_URL);
}

describe("prompt=select_account with ACCOUNT_PICKER off", () => {
  it("is refused, as before", async () => {
    const [h, clientId] = await setUp(false);
    const ada = await signedIn(h, "ada@example.com", "203.0.113.161");
    const location = await locationOf(ada, authorizePath(clientId, "select_account"));
    expect(location.searchParams.get("error")).toBe("unsupported_prompt_select_account");
  });
});

describe("the account picker", () => {
  let h: Harness;
  let clientId = "";

  beforeAll(async () => {
    [h, clientId] = await setUp(true);
  });

  /** A signed-in browser at the picker: the browser and the page's signed query. */
  async function atPicker(email: string, ip: string): Promise<[Browser, string]> {
    const browser = await signedIn(h, email, ip);
    const location = await locationOf(browser, authorizePath(clientId, "select_account"));
    expect(location.pathname).toBe(AUTH_PAGES.selectAccount);
    expect(location.searchParams.get("sig")).toBeTruthy();
    return [browser, location.search.slice(1)];
  }

  it("shows only to an app that asks", async () => {
    const ada = await signedIn(h, "ada@example.com", "203.0.113.162");
    const location = await locationOf(ada, authorizePath(clientId, "consent"));
    expect(location.pathname).toBe(AUTH_PAGES.consent);
  });

  it("continues as the account signed in: on to consent, then a code for that person", async () => {
    const [grace, query] = await atPicker("grace@example.com", "203.0.113.163");
    const outcome = await continueAsSignedIn(grace.caller(), query);
    if (outcome.kind !== "continue") throw new Error("expected to continue");
    const consent = new URL(outcome.url, BASE_URL);
    expect(consent.pathname).toBe(AUTH_PAGES.consent);
    expect(consent.searchParams.get("prompt") ?? "").not.toContain("select_account");

    const answer = await grace.request("POST", "/api/auth/oauth2/consent", {
      json: { accept: true, oauth_query: consent.search.slice(1) },
    });
    const callback = new URL(((await answer.json()) as { url?: string }).url ?? "");
    expect(callback.searchParams.get("code")).toBeTruthy();
    const { rows } = await h.sql(
      "select 1 from oauth_consents c join users u on u.id = c.user_id where u.email = $1",
      ["grace@example.com"],
    );
    expect(rows).toHaveLength(1);
  });

  it("uses another account: signs out, then the request again without the picker", async () => {
    const [alan, query] = await atPicker("alan@example.com", "203.0.113.164");
    const restart = await signOutForAnotherAccount(alan.caller(), query);
    const restarted = new URL(restart, BASE_URL);
    expect(restarted.pathname).toBe("/api/auth/oauth2/authorize");
    expect(restarted.searchParams.has("prompt")).toBe(false);

    const session = await alan.request("GET", "/api/auth/get-session");
    expect(await session.json()).toBeNull();
    const location = await locationOf(alan, restart);
    expect(location.pathname).toBe("/login");
  });

  it("asks again with the picker when the sign-out fails", async () => {
    const [, query] = await atPicker("dorothy@example.com", "203.0.113.167");
    const refused = async () => ({
      ok: false as const,
      status: 500,
      error: { status: 500 },
      setCookies: [],
    });
    const restart = new URL(await signOutForAnotherAccount(refused, query), BASE_URL);
    expect(restart.searchParams.get("prompt")).toBe("select_account");
  });

  it("starts again without the picker when the query was altered", async () => {
    const [katherine, query] = await atPicker("katherine@example.com", "203.0.113.165");
    const altered = new URLSearchParams(query);
    altered.set("scope", "openid profile email offline_access");
    const outcome = await continueAsSignedIn(katherine.caller(), altered.toString());
    expect(outcome.kind).toBe("restart");
    const restarted = new URL(outcome.url, BASE_URL);
    expect(restarted.pathname).toBe("/api/auth/oauth2/authorize");
    expect(restarted.searchParams.has("prompt")).toBe(false);
  });

  it("refuses prompt=none with select_account", async () => {
    const ada = await signedIn(h, "mary@example.com", "203.0.113.166");
    const location = await locationOf(ada, authorizePath(clientId, "none select_account"));
    expect(location.pathname).not.toBe(AUTH_PAGES.selectAccount);
    expect(location.searchParams.get("error")).toBe("invalid_request");
  });
});
