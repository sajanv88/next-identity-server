// The account picker against the real auth configuration (PGlite), over HTTP: the OAuth
// plugin's prompt=select_account, and what the picker's choices do with the accounts a browser
// remembers.
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { freshSignInOverPicker, pickerSafeResolver } from "@/shared/auth/account-picker";
import { rememberedAccounts } from "@/shared/auth/account-switching";
import { AUTH_PAGES } from "@/shared/auth/auth-pages";
import { APP_ORIGIN, BASE_URL, createHarness, linkIn } from "@/shared/auth/test-harness";
import { continueAs, removeFromBrowser } from "./server/select";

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

/** Signs one more person in, in a browser that may have someone signed in already. */
async function signInHere(h: Harness, browser: Browser, email: string) {
  await h.auth.api.signUpEmail({ body: { email, password, name: email.split("@")[0] ?? "" } });
  await h.sql("update users set email_verified = true where email = $1", [email]);
  const response = await browser.request("POST", "/api/auth/sign-in/email", {
    json: { email, password },
  });
  expect(response.status).toBe(200);
}

async function sessionsOf(browser: Browser) {
  return Object.fromEntries(
    (await rememberedAccounts(browser.caller())).map((a) => [a.user.email, a.sessionId]),
  );
}

async function activeSessionId(browser: Browser): Promise<string | undefined> {
  const session = (await (await browser.request("GET", "/api/auth/get-session")).json()) as {
    session?: { id?: string };
  } | null;
  return session?.session?.id;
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
    const active = await activeSessionId(grace);
    const outcome = await continueAs(grace.caller(), query, {
      sessionId: active ?? "",
      activeSessionId: active,
    });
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

  it("continues as another account the browser remembers, and records the switch for the app", async () => {
    const [browser, query] = await atPicker("alan@example.com", "203.0.113.164");
    await signInHere(h, browser, "joan@example.com");
    await h.sql("delete from activity_events");
    const sessions = await sessionsOf(browser);

    const outcome = await continueAs(browser.caller(), query, {
      sessionId: sessions["alan@example.com"] ?? "",
      activeSessionId: sessions["joan@example.com"],
    });
    if (outcome.kind !== "continue") throw new Error("expected to continue");
    const consent = new URL(outcome.url, BASE_URL);
    expect(consent.pathname).toBe(AUTH_PAGES.consent);
    const session = (await (await browser.request("GET", "/api/auth/get-session")).json()) as {
      user: { email: string };
    };
    expect(session.user.email).toBe("alan@example.com");
    const { rows } = await h.sql(
      "select client_id from activity_events where type = 'account_switched'",
    );
    expect(rows).toEqual([{ client_id: clientId }]);
  });

  it("asks again when the chosen account isn't one this browser remembers", async () => {
    const [browser, query] = await atPicker("dorothy@example.com", "203.0.113.167");
    const other = await signedIn(h, "hedy@example.com", "203.0.113.168");
    const outcome = await continueAs(browser.caller(), query, {
      sessionId: (await activeSessionId(other)) ?? "",
      activeSessionId: await activeSessionId(browser),
    });
    expect(outcome.kind).toBe("restart");
    expect(new URL(outcome.url, BASE_URL).searchParams.get("prompt")).toBe("select_account");
    const session = (await (await browser.request("GET", "/api/auth/get-session")).json()) as {
      user: { email: string };
    };
    expect(session.user.email).toBe("dorothy@example.com");
  });

  it("adds another account inside the request: signing in goes on as that person", async () => {
    const [browser, query] = await atPicker("barbara@example.com", "203.0.113.169");
    await h.auth.api.signUpEmail({
      body: { email: "frances@example.com", password, name: "Frances" },
    });
    await h.sql("update users set email_verified = true where email = 'frances@example.com'");
    // What /login?add=1 posts: the password, with the request's signed query.
    const signedIn = await browser.caller()({
      path: "/sign-in/email",
      body: { email: "frances@example.com", password },
      oauthQuery: query,
    });
    const next = new URL(String(signedIn.ok && signedIn.data.url), BASE_URL);
    expect(next.pathname).toBe(AUTH_PAGES.consent);
    expect(Object.keys(await sessionsOf(browser)).sort()).toEqual([
      "barbara@example.com",
      "frances@example.com",
    ]);
  });

  it("removes an account from the browser, then asks again", async () => {
    const [browser, query] = await atPicker("radia@example.com", "203.0.113.170");
    await signInHere(h, browser, "susan@example.com");
    const sessions = await sessionsOf(browser);
    const again = await removeFromBrowser(
      browser.caller(),
      query,
      sessions["susan@example.com"] ?? "",
    );
    expect(new URL(again, BASE_URL).searchParams.get("prompt")).toBe("select_account");
    expect(Object.keys(await sessionsOf(browser))).toEqual(["radia@example.com"]);
  });

  it("starts the request again when the query was altered", async () => {
    const [katherine, query] = await atPicker("katherine@example.com", "203.0.113.165");
    const altered = new URLSearchParams(query);
    altered.set("scope", "openid profile email offline_access");
    const active = await activeSessionId(katherine);
    const outcome = await continueAs(katherine.caller(), altered.toString(), {
      sessionId: active ?? "",
      activeSessionId: active,
    });
    expect(outcome.kind).toBe("restart");
    expect(new URL(outcome.url, BASE_URL).pathname).toBe("/api/auth/oauth2/authorize");
  });

  it("refuses prompt=none with select_account", async () => {
    const ada = await signedIn(h, "mary@example.com", "203.0.113.166");
    const location = await locationOf(ada, authorizePath(clientId, "none select_account"));
    expect(location.pathname).not.toBe(AUTH_PAGES.selectAccount);
    expect(location.searchParams.get("error")).toBe("invalid_request");
  });

  it("sends a request for a fresh sign-in to sign in, not the picker, even when it's met", async () => {
    const ada = await signedIn(h, "ida@example.com", "203.0.113.171");
    for (const [prompt, extra] of [
      ["select_account", "&max_age=3600"],
      ["login select_account", ""],
    ] as const) {
      const location = await locationOf(ada, `${authorizePath(clientId, prompt)}${extra}`);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("prompt")).toBe("login");
    }
  });

  it("switches only for a request that asked for the picker", async () => {
    const [browser, query] = await atPicker("lise@example.com", "203.0.113.172");
    await signInHere(h, browser, "emmy@example.com");
    const sessions = await sessionsOf(browser);
    // Consent's query: signed by the plugin, past the picker, and maybe past a max_age.
    const consent = await locationOf(browser, authorizePath(clientId, "consent"));
    expect(consent.pathname).toBe(AUTH_PAGES.consent);
    expect(query).toContain("select_account");

    const outcome = await continueAs(browser.caller(), consent.search.slice(1), {
      sessionId: sessions["lise@example.com"] ?? "",
      activeSessionId: sessions["emmy@example.com"],
    });
    expect(outcome.kind).toBe("restart");
    const session = (await (await browser.request("GET", "/api/auth/get-session")).json()) as {
      user: { email: string };
    };
    expect(session.user.email).toBe("emmy@example.com");
  });

  it("refuses an app's request on the endpoints that switch or remove an account", async () => {
    const [browser, query] = await atPicker("chien@example.com", "203.0.113.173");
    await signInHere(h, browser, "maria@example.com");
    const sessions = await rememberedAccounts(browser.caller());
    const chien = sessions.find((account) => account.user.email === "chien@example.com");
    for (const path of ["/multi-session/set-active", "/multi-session/revoke"]) {
      const response = await browser.request("POST", `/api/auth${path}`, {
        json: { sessionToken: chien?.token, oauth_query: query },
      });
      expect(response.status).toBe(400);
    }
    expect(await activeSessionId(browser)).not.toBe(chien?.sessionId);
  });
});

describe("a fresh sign-in over the picker", () => {
  it("asks to sign in instead, keeping the other prompts", () => {
    expect(freshSignInOverPicker({ prompt: "select_account", max_age: "0" })).toEqual({
      prompt: "login",
      max_age: "0",
    });
    expect(freshSignInOverPicker({ prompt: "consent select_account login" })).toEqual({
      prompt: "login consent",
    });
    expect(freshSignInOverPicker({ prompt: "select_account consent" })).toBeUndefined();
    expect(freshSignInOverPicker({ prompt: "login", max_age: "60" })).toBeUndefined();
  });

  it("holds a pushed request to it too, only with the picker on", async () => {
    const pushed = async (_input: unknown) => ({
      prompt: "select_account",
      max_age: "60",
      client_id: "a",
    });
    expect(await pickerSafeResolver(pushed, true)({} as never)).toMatchObject({ prompt: "login" });
    expect(await pickerSafeResolver(pushed, false)({} as never)).toMatchObject({
      prompt: "select_account",
    });
  });
});
