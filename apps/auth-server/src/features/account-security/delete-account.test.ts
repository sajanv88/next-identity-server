// Deleting your own account, against the real auth configuration (PGlite): the server function
// the profile's dialog calls, and the rules on Better Auth's /delete-user underneath it.

import { createOrganization, markOrganizationDomainsVerified } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { createHarness, linkIn } from "@/shared/auth/test-harness";
import { parseForm } from "@/shared/validation/field-errors";
import { DeleteAccountSchema } from "./schemas/account";
import { deleteOwnAccount } from "./server/delete-account";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Browser = ReturnType<Harness["browser"]>;

const password = "correct horse battery staple";

describe("the delete-account form's rules", () => {
  it("asks for the email address and the password", () => {
    expect(parseForm(DeleteAccountSchema, { confirmation: "", password: "" })).toEqual({
      ok: false,
      errors: { confirmation: "confirmEmailRequired", password: "passwordRequired" },
    });
    expect(
      parseForm(DeleteAccountSchema, { confirmation: "  Ada@Example.com ", password }),
    ).toEqual({ ok: true, value: { confirmation: "ada@example.com", password } });
  });
});

describe("deleting your own account", () => {
  let h: Harness;
  let ip = 10;

  const cookies = (browser: Browser) =>
    new Headers({ cookie: [...browser.jar].map(([name, value]) => `${name}=${value}`).join("; ") });
  const sessionOf = (browser: Browser) => h.auth.api.getSession({ headers: cookies(browser) });

  async function signUp(email: string): Promise<Browser> {
    ip += 1;
    const browser = h.browser(`203.0.113.${ip}`);
    await browser.request("POST", "/api/auth/sign-up/email", {
      json: { email, password, name: "Ada" },
    });
    await browser.request("GET", linkIn(h.emails.at(-1)));
    return browser;
  }

  async function signIn(email: string): Promise<Browser> {
    ip += 1;
    const browser = h.browser(`203.0.113.${ip}`);
    await browser.request("POST", "/api/auth/sign-in/email", { json: { email, password } });
    return browser;
  }

  async function userId(email: string): Promise<string | undefined> {
    const { rows } = await h.sql("select id from users where email = $1", [email]);
    return (rows[0] as { id: string } | undefined)?.id;
  }

  beforeAll(async () => {
    h = await createHarness();
  });

  it("deletes it with the password, signs out every device, and says so everywhere", async () => {
    const { deliveries } = await h.webhookReceiver({ events: ["user.deleted"], personal: true });
    const laptop = await signUp("ada@example.com");
    const phone = await signIn("ada@example.com");
    const id = await userId("ada@example.com");

    expect(
      await deleteOwnAccount(laptop.caller(), "ada@example.com", {
        confirmation: "ada@example.com",
        password,
      }),
    ).toEqual({ kind: "deleted" });

    expect(await userId("ada@example.com")).toBeUndefined();
    expect(await sessionOf(laptop)).toBeNull();
    expect(await sessionOf(phone)).toBeNull();

    const email = h.emails.at(-1);
    expect(email?.to).toBe("ada@example.com");
    expect(email?.subject).toContain("Your account has been deleted");
    expect(email?.text).toContain("You deleted your");

    const { rows } = await h.sql(
      "select outcome from activity_events where type = 'account_deleted' and user_id = $1",
      [id],
    );
    expect(rows).toEqual([{ outcome: "ok" }]);

    const sent = await deliveries();
    expect(sent.map((row) => [row.event_type, row.payload.user_id])).toEqual([
      ["user.deleted", id],
    ]);
    expect(sent[0]?.payload).toMatchObject({ actor_user_id: id, email: "ada@example.com" });
  });

  it("keeps it when the password or the typed address is wrong", async () => {
    const browser = await signUp("grace@example.com");
    expect(
      await deleteOwnAccount(browser.caller(), "grace@example.com", {
        confirmation: "grace@example.com",
        password: "not my password",
      }),
    ).toEqual({ kind: "field", field: "password", message: "wrongPassword" });
    expect(
      await deleteOwnAccount(browser.caller(), "grace@example.com", {
        confirmation: "someone@example.com",
        password,
      }),
    ).toEqual({ kind: "mismatch" });
    expect(await userId("grace@example.com")).toBeDefined();
    expect(await sessionOf(browser)).not.toBeNull();
  });

  it("refuses an admin's own account", async () => {
    const browser = await signUp("root@example.com");
    await h.sql("update users set role = 'admin' where email = 'root@example.com'");
    expect(
      await deleteOwnAccount(browser.caller(), "root@example.com", {
        confirmation: "root@example.com",
        password,
      }),
    ).toEqual({ kind: "failed", message: "adminCannotDeleteSelf" });
    expect(await userId("root@example.com")).toBeDefined();
  });

  it("refuses an account an organization manages", async () => {
    const made = await createOrganization(h.database, { name: "Acme", domains: ["acme.example"] });
    if (made.status !== "created") throw new Error("not created");
    const browser = await signUp("bob@sales.acme.example");
    expect(
      await deleteOwnAccount(browser.caller(), "bob@sales.acme.example", {
        confirmation: "bob@sales.acme.example",
        password,
      }),
      // Not yet: the domain isn't proven.
    ).toEqual({ kind: "deleted" });

    await markOrganizationDomainsVerified(h.database, made.id, ["acme.example"]);
    const carol = await signUp("carol@acme.example");
    expect(
      await deleteOwnAccount(carol.caller(), "carol@acme.example", {
        confirmation: "carol@acme.example",
        password,
      }),
    ).toEqual({ kind: "failed", message: "accountManaged" });
    expect(await userId("carol@acme.example")).toBeDefined();
  });

  it("never deletes without the password, nor by an emailed link", async () => {
    const browser = await signUp("alan@example.com");
    for (const json of [
      {},
      { password: "" },
      { password, token: "abc" },
      { password, callbackURL: "/" },
    ]) {
      const response = await browser.request("POST", "/api/auth/delete-user", { json });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { code?: string }).code).toBe("PASSWORD_REQUIRED");
    }
    const callback = await browser.request("GET", "/api/auth/delete-user/callback?token=abc");
    expect(callback.status).toBe(404);
    expect(await userId("alan@example.com")).toBeDefined();
    expect(await sessionOf(browser)).not.toBeNull();
  });
});
