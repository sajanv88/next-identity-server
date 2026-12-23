// My profile's passkeys through the feature's server functions, against the real configuration
// (PGlite), with a software authenticator for the browser and the device.
import { commonAuthenticatorNames } from "@better-auth/passkey";
import { listPasskeys } from "@repo/db";
import * as v from "valibot";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuthenticator } from "@/shared/auth/test-authenticator";
import { BASE_URL, createHarness, linkIn } from "@/shared/auth/test-harness";
import { PasskeyRegistrationSchema } from "./schemas/passkeys";
import {
  finishAddingPasskey,
  removePasskey,
  renamePasskey,
  startAddingPasskey,
  toPasskeyRow,
} from "./server/passkeys";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";
const RP_ID = "auth.localtest.me";

describe("managing passkeys", () => {
  let h: Harness;
  let nextIp = 1;

  async function signedIn(email: string): Promise<{ browser: Browser; userId: string }> {
    const browser = h.browser(`198.51.100.${nextIp++}`);
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: "Person" },
    });
    await browser.request("GET", linkIn(h.emails.at(-1)));
    const response = await browser.request("GET", "/api/auth/get-session");
    const body = (await response.json()) as { user: { id: string } };
    return { browser, userId: body.user.id };
  }

  async function added(browser: Browser, name = "Laptop") {
    const started = await startAddingPasskey(browser.caller(), password);
    if (!started.ok) throw new Error("not started");
    const device = createAuthenticator({ origin: BASE_URL, rpId: RP_ID });
    const response = v.parse(PasskeyRegistrationSchema, device.create(started.options));
    return finishAddingPasskey(browser.caller(), response, name);
  }

  beforeAll(async () => {
    h = await createHarness({ passkeys: { rpId: RP_ID } });
  });

  it("asks for the password, then adds one with its name", async () => {
    const { browser, userId } = await signedIn("ada@localtest.me");
    expect(await startAddingPasskey(browser.caller(), "not the password")).toEqual({
      ok: false,
      field: "wrongPassword",
    });
    expect(await added(browser)).toEqual({ ok: true });
    const rows = (await listPasskeys(h.database, userId)).map(toPasskeyRow);
    expect(rows).toEqual([
      { id: expect.any(String), label: "Laptop", synced: true, createdAt: expect.any(String) },
    ]);
  });

  it("can't finish without starting, as when the five minutes ran out", async () => {
    const { browser } = await signedIn("late@localtest.me");
    const started = await startAddingPasskey(browser.caller(), password);
    if (!started.ok) throw new Error("not started");
    await h.sql(
      "update verifications set expires_at = now() - interval '1 second' where value = (select id::text from users where email = $1)",
      ["late@localtest.me"],
    );
    const device = createAuthenticator({ origin: BASE_URL, rpId: RP_ID });
    const response = v.parse(PasskeyRegistrationSchema, device.create(started.options));
    expect(await finishAddingPasskey(browser.caller(), response, "")).toEqual({
      ok: false,
      message: "passkeyStartAgain",
    });
  });

  it("renames and removes only the person's own", async () => {
    const owner = await signedIn("owner@localtest.me");
    const other = await signedIn("other@localtest.me");
    await added(owner.browser);
    const [passkey] = await listPasskeys(h.database, owner.userId);
    if (!passkey) throw new Error("no passkey");

    expect(await renamePasskey(other.browser.caller(), passkey.id, "Mine now")).toBe(false);
    expect(await removePasskey(other.browser.caller(), passkey.id)).toBe(false);

    expect(await renamePasskey(owner.browser.caller(), passkey.id, "Phone")).toBe(true);
    expect((await listPasskeys(h.database, owner.userId))[0]?.name).toBe("Phone");
    expect(await removePasskey(owner.browser.caller(), passkey.id)).toBe(true);
    expect(await listPasskeys(h.database, owner.userId)).toEqual([]);
  });

  it("names a passkey without a name after its authenticator, when it's a known one", () => {
    const [aaguid, name] = Object.entries(commonAuthenticatorNames)[0] ?? [];
    const base = { id: "p", backedUp: false, createdAt: new Date(0) };
    expect(toPasskeyRow({ ...base, name: null, aaguid: aaguid ?? null }).label).toBe(name);
    expect(toPasskeyRow({ ...base, name: null, aaguid: null }).label).toBe("");
  });
});
