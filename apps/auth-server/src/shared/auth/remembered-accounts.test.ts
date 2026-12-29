// More than one account in a browser (ACCOUNT_PICKER), through the real createAuth()
// configuration: who a browser remembers, switching, removing one, signing out of all, and the
// cookies' scope.
import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberedAccounts, removeAccount, switchAccount } from "./account-switching";
import { MAX_REMEMBERED_ACCOUNTS } from "./remembered-accounts";
import { APP_ORIGIN, createHarness } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const LOGOUT_URI = "https://app.localtest.me/api/auth/backchannel-logout";
const redirectUri = `${APP_ORIGIN}/zone/callback`;

describe("remembered accounts", () => {
  const realFetch = globalThis.fetch;
  let h: Harness;
  let nextIp = 1;
  let delivered: string[] = [];

  beforeAll(async () => {
    h = await createHarness({ accountPicker: true });
    await signUp("ops@localtest.me");
    await h.sql("update users set role = 'admin' where email = 'ops@localtest.me'");
  });

  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === LOGOUT_URI) {
        delivered.push(new URLSearchParams(String(init?.body ?? "")).get("logout_token") ?? "");
        return new Response(null, { status: 200 });
      }
      return realFetch(input, init);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const fresh = () => h.browser(`198.51.100.${nextIp++}`);

  async function signUp(email: string) {
    await h.auth.api.signUpEmail({ body: { email, password, name: email.split("@")[0] ?? "" } });
    await h.sql("update users set email_verified = true where email = $1", [email]);
  }

  /** `from`: another address, past the sign-in rate limit of one. */
  async function signIn(browser: Browser, email: string, from?: string) {
    const response = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
      ...(from ? { headers: { "x-forwarded-for": `${from}, 10.0.0.2` } } : {}),
    });
    expect(response.status).toBe(200);
    return response;
  }

  async function activeEmail(browser: Browser) {
    const session = await (await browser.request("GET", "/api/auth/get-session")).json();
    return (session as { user?: { email?: string } } | null)?.user?.email ?? null;
  }

  const userId = async (email: string) => {
    const { rows } = await h.sql("select id from users where email = $1", [email]);
    return String((rows[0] as { id?: string } | undefined)?.id);
  };

  type Event = {
    user_id: string | null;
    previous_user_id: string | null;
    client_id: string | null;
    detail: string | null;
  };

  const events = async (type: string): Promise<Event[]> =>
    (
      await h.sql(
        "select user_id, previous_user_id, client_id, detail from activity_events where type = $1 order by at, id",
        [type],
      )
    ).rows as Event[];

  it("remembers each person signed in, on this host only, and switches between them", async () => {
    await signUp("ada@localtest.me");
    await signUp("bob@localtest.me");
    const browser = fresh();
    const first = await signIn(browser, "ada@localtest.me");
    const second = await signIn(browser, "bob@localtest.me");

    for (const response of [first, second]) {
      const cookies = response.headers.getSetCookie();
      const remembered = cookies.filter((cookie) => cookie.includes("_multi-"));
      expect(remembered).toHaveLength(1);
      expect(remembered[0]).not.toMatch(/domain=/i);
      // The active session stays on COOKIE_DOMAIN, for the sibling apps.
      expect(cookies.find((cookie) => cookie.startsWith("nvx-auth.session_token="))).toMatch(
        /domain=\.?localtest\.me/i,
      );
    }

    const accounts = await rememberedAccounts(browser.caller());
    expect(accounts.map((account) => account.user.email).sort()).toEqual([
      "ada@localtest.me",
      "bob@localtest.me",
    ]);
    expect(await activeEmail(browser)).toBe("bob@localtest.me");

    await h.sql("delete from activity_events");
    const ada = accounts.find((account) => account.user.email === "ada@localtest.me");
    const switched = await switchAccount(browser.caller(), ada?.sessionId ?? "");
    expect(switched?.ok).toBe(true);
    expect(switched?.setCookies.some((cookie) => /domain=/i.test(cookie))).toBe(true);
    expect(await activeEmail(browser)).toBe("ada@localtest.me");
    expect(await events("account_switched")).toEqual([
      {
        user_id: await userId("ada@localtest.me"),
        previous_user_id: await userId("bob@localtest.me"),
        client_id: null,
        detail: null,
      },
    ]);
  });

  it("forgets an account with the browser when it wasn't to be kept signed in", async () => {
    await signUp("cleo@localtest.me");
    await signUp("dan@localtest.me");
    const remembered = (response: Response) =>
      response.headers.getSetCookie().find((cookie) => cookie.includes("_multi-")) ?? "";
    const browser = fresh();
    const kept = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email: "cleo@localtest.me", password, rememberMe: true },
    });
    expect(remembered(kept)).toMatch(/max-age=[1-9]/i);

    const notKept = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email: "dan@localtest.me", password, rememberMe: false },
      headers: { "x-forwarded-for": "198.51.100.250, 10.0.0.2" },
    });
    expect(notKept.status).toBe(200);
    expect(remembered(notKept)).toContain("_multi-");
    expect(remembered(notKept)).not.toMatch(/max-age|expires/i);
    expect(remembered(notKept)).not.toMatch(/domain=/i);

    // Each account keeps its own choice when it becomes active again.
    const sessionCookie = (cookies: string[]) =>
      cookies.find((cookie) => cookie.startsWith("nvx-auth.session_token=")) ?? "";
    const dontRemember = (cookies: string[]) =>
      cookies.find((cookie) => cookie.startsWith("nvx-auth.dont_remember=")) ?? "";
    const accounts = await rememberedAccounts(browser.caller());
    const idOf = (email: string) =>
      accounts.find((account) => account.user.email === email)?.sessionId ?? "";
    const toCleo = await switchAccount(browser.caller(), idOf("cleo@localtest.me"));
    expect(sessionCookie(toCleo?.setCookies ?? [])).toMatch(/max-age=[1-9]/i);
    expect(dontRemember(toCleo?.setCookies ?? [])).toMatch(/max-age=0/i);
    const toDan = await switchAccount(browser.caller(), idOf("dan@localtest.me"));
    expect(sessionCookie(toDan?.setCookies ?? [])).not.toMatch(/max-age|expires/i);
    expect(dontRemember(toDan?.setCookies ?? [])).toMatch(/^nvx-auth\.dont_remember=[^;]+/);
    expect(dontRemember(toDan?.setCookies ?? [])).not.toMatch(/max-age=0/i);
    expect(toDan?.setCookies.filter((c) => c.startsWith("nvx-auth.session_token="))).toHaveLength(
      1,
    );
  });

  it("switches only to a session this browser remembers", async () => {
    await signUp("cy@localtest.me");
    await signUp("dee@localtest.me");
    const cy = fresh();
    await signIn(cy, "cy@localtest.me");
    const dee = fresh();
    await signIn(dee, "dee@localtest.me");
    const [deeSession] = await rememberedAccounts(dee.caller());

    expect(await switchAccount(cy.caller(), deeSession?.sessionId ?? "")).toBeUndefined();
    const forged = await cy.request("POST", "/api/auth/multi-session/set-active", {
      json: { sessionToken: deeSession?.token },
    });
    expect(forged.status).toBe(401);
    expect(await activeEmail(cy)).toBe("cy@localtest.me");
  });

  it("names the app a switch is for only when its request is vouched for", async () => {
    await signUp("eve@localtest.me");
    await signUp("fay@localtest.me");
    const browser = fresh();
    await signIn(browser, "eve@localtest.me");
    await signIn(browser, "fay@localtest.me");
    const eve = (await rememberedAccounts(browser.caller())).find(
      (account) => account.user.email === "eve@localtest.me",
    );
    await h.sql("delete from activity_events");

    await switchAccount(browser.caller(), eve?.sessionId ?? "", "client_id=forged&sig=nope");
    expect((await events("account_switched")).map((event) => event.client_id)).toEqual([null]);
  });

  it("keeps one session per person: signing in again replaces the older one", async () => {
    await signUp("gus@localtest.me");
    const browser = fresh();
    await signIn(browser, "gus@localtest.me");
    await h.sql("delete from activity_events");
    await signIn(browser, "gus@localtest.me");

    const gus = await userId("gus@localtest.me");
    expect(await rememberedAccounts(browser.caller())).toHaveLength(1);
    const sessions = await h.sql("select id from sessions where user_id = $1", [gus]);
    expect(sessions.rows).toHaveLength(1);
    expect(await events("sign_out")).toEqual([
      { user_id: gus, previous_user_id: null, client_id: null, detail: "replaced" },
    ]);
  });

  it(`remembers ${MAX_REMEMBERED_ACCOUNTS} accounts; one more is active but not remembered`, async () => {
    const browser = fresh();
    const emails = Array.from(
      { length: MAX_REMEMBERED_ACCOUNTS + 1 },
      (_, i) => `many${i}@localtest.me`,
    );
    for (const [i, email] of emails.entries()) {
      await signUp(email);
      await signIn(browser, email, `192.0.2.${i + 1}`);
    }
    expect(await activeEmail(browser)).toBe(emails.at(-1));
    expect((await rememberedAccounts(browser.caller())).map((a) => a.user.email).sort()).toEqual(
      emails.slice(0, MAX_REMEMBERED_ACCOUNTS).sort(),
    );
    const cookieHeader = [...browser.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    expect(cookieHeader.length).toBeLessThan(2048);
  });

  it("removes one account, and the next becomes active when it was the active one", async () => {
    await signUp("hal@localtest.me");
    await signUp("ivy@localtest.me");
    const browser = fresh();
    await signIn(browser, "hal@localtest.me");
    await signIn(browser, "ivy@localtest.me");
    const ivy = (await rememberedAccounts(browser.caller())).find(
      (account) => account.user.email === "ivy@localtest.me",
    );
    await h.sql("delete from activity_events");

    expect(await removeAccount(browser.caller(), ivy?.sessionId ?? "")).toBe(true);
    expect(await activeEmail(browser)).toBe("hal@localtest.me");
    expect((await rememberedAccounts(browser.caller())).map((a) => a.user.email)).toEqual([
      "hal@localtest.me",
    ]);
    expect(await events("sign_out")).toEqual([
      {
        user_id: await userId("ivy@localtest.me"),
        previous_user_id: null,
        client_id: null,
        detail: "removed",
      },
    ]);
    expect(await removeAccount(browser.caller(), ivy?.sessionId ?? "")).toBe(false);
  });

  it("signs out of every account in the browser, and each one's apps hear of it", async () => {
    const admin = fresh();
    await signIn(admin, "ops@localtest.me");
    const client = await h.auth.api.adminCreateOAuthClient({
      body: {
        client_name: "Zone",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "client_secret_basic",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        require_pkce: true,
        enable_end_session: true,
        skip_consent: true,
        backchannel_logout_uri: LOGOUT_URI,
      },
      headers: new Headers({
        cookie: [...admin.jar].map(([name, value]) => `${name}=${value}`).join("; "),
      }),
    });

    // With the login hint naming the active account, so the picker doesn't ask.
    async function connect(browser: Browser, email: string) {
      const verifier = randomBytes(32).toString("base64url");
      const authorize = await browser.request(
        "GET",
        `/api/auth/oauth2/authorize?${new URLSearchParams({
          response_type: "code",
          client_id: client.client_id,
          redirect_uri: redirectUri,
          scope: "openid offline_access",
          state: "s",
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256",
          login_hint: email,
        })}`,
      );
      const code = new URL(authorize.headers.get("location") ?? "").searchParams.get("code");
      const token = await browser.request("POST", "/api/auth/oauth2/token", {
        form: {
          grant_type: "authorization_code",
          code: code ?? "",
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        headers: {
          authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}`,
        },
      });
      expect((await token.json()).refresh_token).toEqual(expect.any(String));
    }

    await signUp("jo@localtest.me");
    await signUp("kim@localtest.me");
    const browser = fresh();
    await signIn(browser, "jo@localtest.me");
    await connect(browser, "jo@localtest.me");
    await signIn(browser, "kim@localtest.me");
    await connect(browser, "kim@localtest.me");
    await h.sql("delete from activity_events");
    delivered = [];

    const signedOut = await browser.request("POST", "/api/auth/sign-out");
    expect(signedOut.status).toBe(200);
    expect(
      signedOut.headers
        .getSetCookie()
        .filter((cookie) => cookie.includes("_multi-"))
        .every((cookie) => /max-age=0/i.test(cookie) && !/domain=/i.test(cookie)),
    ).toBe(true);
    expect(await activeEmail(browser)).toBeNull();
    const left = await h.sql(
      "select s.id from sessions s join users u on u.id = s.user_id where u.email in ('jo@localtest.me', 'kim@localtest.me')",
    );
    expect(left.rows).toEqual([]);
    expect((await events("sign_out")).map((event) => event.detail)).toEqual(["self", "self"]);
    await vi.waitFor(() => expect(delivered).toHaveLength(2));
  });

  it("holds a switched-to account to required two-factor", async () => {
    await signUp("lee@localtest.me");
    await signUp("max@localtest.me");
    const browser = fresh();
    await signIn(browser, "lee@localtest.me");
    await signIn(browser, "max@localtest.me");
    await h.sql("update users set two_factor_required = true where email = 'lee@localtest.me'");
    const lee = (await rememberedAccounts(browser.caller())).find(
      (account) => account.user.email === "lee@localtest.me",
    );

    expect((await switchAccount(browser.caller(), lee?.sessionId ?? ""))?.ok).toBe(true);
    // Until it's on, shared-cookie apps see no session (two-factor-policy.ts).
    expect(await activeEmail(browser)).toBeNull();
  });
});

describe("without the account picker", () => {
  it("remembers no accounts", async () => {
    const h = await createHarness();
    await h.auth.api.signUpEmail({
      body: { email: "nia@localtest.me", password, name: "nia" },
    });
    await h.sql("update users set email_verified = true");
    const browser = h.browser();
    const response = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email: "nia@localtest.me", password },
    });
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes("_multi-"))).toBe(
      false,
    );
    const list = await browser.request("GET", "/api/auth/multi-session/list-device-sessions");
    expect(list.status).toBe(404);
  });
});
