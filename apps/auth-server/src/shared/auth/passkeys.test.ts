// Passkeys through the real createAuth() configuration, with a software authenticator that
// plays the browser and the device: adding one while signed in, then signing in with it, and
// every way a forged, replayed or weakened one is refused.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { warnAboutPasskeysElsewhere } from "./passkeys";
import { createAuthenticator } from "./test-authenticator";
import { BASE_URL, createHarness } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;
type Authenticator = ReturnType<typeof createAuthenticator>;

const password = "correct horse battery staple";
const RP_ID = "auth.localtest.me";

describe("passkeys", () => {
  let h: Harness;
  let nextIp = 1;

  beforeAll(async () => {
    h = await createHarness({ passkeys: { rpId: RP_ID } });
  });

  const fresh = () => h.browser(`198.51.100.${nextIp++}`);

  async function signedIn(email: string): Promise<Browser> {
    await h.auth.api.signUpEmail({ body: { email, password, name: email.split("@")[0] ?? "" } });
    await h.sql("update users set email_verified = true where email = $1", [email]);
    const browser = fresh();
    const response = await browser.request("POST", "/api/auth/sign-in/email", {
      json: { email, password },
    });
    expect(response.status).toBe(200);
    return browser;
  }

  /** My profile's Add a passkey asks for the password first. */
  async function allowEnrollment(browser: Browser, given = password) {
    return browser.request("POST", "/api/auth/passkey/allow-enrollment", {
      json: { password: given },
    });
  }

  /** My profile's Add a passkey: the options, the device, then the answer. */
  async function addPasskey(browser: Browser, device: Authenticator) {
    const options = await browser.request("GET", "/api/auth/passkey/generate-register-options");
    expect(options.status).toBe(200);
    const verify = await browser.request("POST", "/api/auth/passkey/verify-registration", {
      json: { response: device.create(await options.json()), name: "Laptop" },
    });
    return verify;
  }

  /** /login's passkey button: the options, the device, then the answer. */
  async function signInWith(device: Authenticator, browser = fresh()) {
    const options = await browser.request("GET", "/api/auth/passkey/generate-authenticate-options");
    expect(options.status).toBe(200);
    const assertion = device.get(await options.json());
    const verify = await browser.request("POST", "/api/auth/passkey/verify-authentication", {
      json: { response: assertion },
    });
    return { browser, verify, assertion };
  }

  async function sessionOf(browser: Browser) {
    const response = await browser.request("GET", "/api/auth/get-session");
    return (await response.json()) as { user?: { email: string } } | null;
  }

  async function personWithPasskey(email: string) {
    const device = createAuthenticator({ origin: BASE_URL, rpId: RP_ID });
    const browser = await signedIn(email);
    await allowEnrollment(browser);
    expect((await addPasskey(browser, device)).status).toBe(200);
    return device;
  }

  it("adds a passkey for someone signed in, and signs them in with it", async () => {
    const device = await personWithPasskey("ada@localtest.me");
    const { rows } = await h.sql(
      "select p.name, p.backed_up from passkeys p join users u on u.id = p.user_id where u.email = $1",
      ["ada@localtest.me"],
    );
    expect(rows).toEqual([{ name: "Laptop", backed_up: true }]);

    const { browser, verify } = await signInWith(device);
    expect(verify.status).toBe(200);
    expect((await sessionOf(browser))?.user?.email).toBe("ada@localtest.me");
  });

  it("adds none without a session", async () => {
    const options = await fresh().request("GET", "/api/auth/passkey/generate-register-options");
    expect(options.status).toBe(401);
  });

  it("adds none on a session alone, without the server's go-ahead", async () => {
    const browser = await signedIn("stolen@localtest.me");
    const options = await browser.request("GET", "/api/auth/passkey/generate-register-options");
    expect(options.status).toBe(403);
    expect(await options.json()).toMatchObject({ code: "PASSKEY_ENROLLMENT_NOT_ALLOWED" });
  });

  it("adds one passkey per go-ahead, for that session only, within minutes", async () => {
    const device = createAuthenticator({ origin: BASE_URL, rpId: RP_ID });
    const browser = await signedIn("once@localtest.me");
    await allowEnrollment(browser);
    expect((await addPasskey(browser, device)).status).toBe(200);
    const again = await browser.request("GET", "/api/auth/passkey/generate-register-options");
    expect(again.status).toBe(403);

    const other = fresh();
    await other.request("POST", "/api/auth/sign-in/email", {
      json: { email: "once@localtest.me", password },
    });
    await allowEnrollment(browser);
    const elsewhere = await other.request("GET", "/api/auth/passkey/generate-register-options");
    expect(elsewhere.status).toBe(403);

    await h.sql(
      "update verifications set expires_at = now() - interval '1 second' where value = (select id::text from users where email = $1)",
      ["once@localtest.me"],
    );
    const late = await browser.request("GET", "/api/auth/passkey/generate-register-options");
    expect(late.status).toBe(403);
  });

  it("asks for the password before it lets a passkey be added", async () => {
    const browser = await signedIn("checked@localtest.me");
    const wrong = await allowEnrollment(browser, "not the password");
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ code: "INVALID_PASSWORD" });
    const options = await browser.request("GET", "/api/auth/passkey/generate-register-options");
    expect(options.status).toBe(403);
    expect((await allowEnrollment(fresh())).status).toBe(401);
  });

  it("emails the person when a passkey is added, and keeps names short", async () => {
    const device = createAuthenticator({ origin: BASE_URL, rpId: RP_ID });
    const browser = await signedIn("told@localtest.me");
    await allowEnrollment(browser);
    const options = await browser.request("GET", "/api/auth/passkey/generate-register-options");
    const long = await browser.request("POST", "/api/auth/passkey/verify-registration", {
      json: { response: device.create(await options.json()), name: "x".repeat(65) },
    });
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ code: "PASSKEY_NAME_TOO_LONG" });

    expect((await addPasskey(browser, device)).status).toBe(200);
    await h.settled();
    const email = h.emails.at(-1);
    expect(email?.to).toBe("told@localtest.me");
    expect(email?.subject).toContain("A passkey was added to your account");
    expect(email?.text).toContain("Laptop");
  });

  it("stops at ten passkeys", async () => {
    const browser = await signedIn("full@localtest.me");
    await h.sql(
      `insert into passkeys (user_id, credential_id, public_key, counter, device_type, backed_up)
       select id, 'full-' || n, 'k', 0, 'multiDevice', true from users, generate_series(1, 10) n
       where email = $1`,
      ["full@localtest.me"],
    );
    const refused = await allowEnrollment(browser);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: "PASSKEY_LIMIT_REACHED" });
  });

  it("records the domain a passkey was made for, and warns at start about others", async () => {
    await personWithPasskey("domain@localtest.me");
    const { rows } = await h.sql(
      "select p.rp_id from passkeys p join users u on u.id = p.user_id where u.email = $1",
      ["domain@localtest.me"],
    );
    expect(rows).toEqual([{ rp_id: RP_ID }]);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await warnAboutPasskeysElsewhere(h.database, RP_ID);
    expect(warn).not.toHaveBeenCalled();
    await warnAboutPasskeysElsewhere(h.database, "id.localtest.me");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`made for ${RP_ID}, not id.localtest.me`),
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`PASSKEY_RP_ID=${RP_ID}`));
    warn.mockRestore();
  });

  it("refuses a challenge used twice", async () => {
    const device = await personWithPasskey("replay@localtest.me");
    const { browser, assertion } = await signInWith(device);
    const again = await browser.request("POST", "/api/auth/passkey/verify-authentication", {
      json: { response: assertion },
    });
    expect(again.status).toBe(400);
  });

  it("refuses a passkey used on another site, or for another domain", async () => {
    const device = await personWithPasskey("phished@localtest.me");
    device.state.origin = "https://auth.localtest.me.evil.example";
    expect((await signInWith(device)).verify.status).toBe(400);
    device.state.origin = BASE_URL;
    device.state.rpId = "evil.example";
    expect((await signInWith(device)).verify.status).toBe(400);
  });

  it("refuses a passkey that didn't verify the person", async () => {
    const device = await personWithPasskey("presence@localtest.me");
    device.state.userVerified = false;
    const { browser, verify } = await signInWith(device);
    expect(verify.status).toBe(400);
    expect(await sessionOf(browser)).toBeNull();
  });

  it("refuses a cloned passkey, whose counter went backwards", async () => {
    const device = await personWithPasskey("cloned@localtest.me");
    expect((await signInWith(device)).verify.status).toBe(200);
    expect((await signInWith(device)).verify.status).toBe(200);
    device.state.counter = 0;
    expect((await signInWith(device)).verify.status).toBe(400);
  });

  it("refuses a disabled account", async () => {
    const device = await personWithPasskey("disabled@localtest.me");
    await h.sql("update users set banned = true where email = $1", ["disabled@localtest.me"]);
    const { browser, verify } = await signInWith(device);
    expect(verify.status).toBe(403);
    expect(await sessionOf(browser)).toBeNull();
  });
});

describe("passkeys turned off", () => {
  it("has no passkey endpoints", async () => {
    const h = await createHarness();
    const browser = h.browser("198.51.100.250");
    for (const path of [
      "/api/auth/passkey/generate-authenticate-options",
      "/api/auth/passkey/generate-register-options",
    ]) {
      expect((await browser.request("GET", path)).status).toBe(404);
    }
  });
});
