// The emails' short links (email-links.ts) against the real auth configuration (PGlite).
import { beforeAll, describe, expect, it } from "vitest";
import { BASE_URL, createHarness, linkIn } from "./test-harness";

type Harness = Awaited<ReturnType<typeof createHarness>>;

const password = "correct horse battery staple";
const LINK = new RegExp(`^${BASE_URL}/api/auth/l/[A-Za-z0-9_-]{22}$`);

describe("short links in emails", () => {
  let h: Harness;
  let link: string;

  beforeAll(async () => {
    h = await createHarness();
    await h.browser("203.0.113.240").request("POST", "/api/auth/sign-up/email", {
      json: { email: "ada@example.com", password, name: "Ada" },
    });
    await h.browser("203.0.113.240").request("GET", linkIn(h.emails.at(-1)));
    await h.browser("203.0.113.241").request("POST", "/api/auth/sign-in/magic-link", {
      json: { email: "ada@example.com", callbackURL: "/account/security" },
    });
    link = linkIn(h.emails.at(-1));
  });

  it("puts a short link in both parts of the email, and nothing longer", () => {
    const email = h.emails.at(-1);
    expect(link).toMatch(LINK);
    expect(email?.html).toContain(link);
    expect(email?.html).not.toContain("magic-link/verify");
    expect(email?.text).not.toContain("magic-link/verify");
  });

  it("redirects to Better Auth's address, which signs in", async () => {
    const address = new URL(await h.addressBehind(link));
    expect(address.pathname).toBe("/api/auth/magic-link/verify");
    expect(address.searchParams.get("callbackURL")).toBe("/account/security");

    const browser = h.browser("203.0.113.242");
    const opened = await browser.request("GET", link);
    expect(opened.headers.get("location")).toContain("/account/security");
    expect(browser.jar.size).toBeGreaterThan(0);
  });

  it("keeps neither the id nor the address readable in the database", async () => {
    const address = await h.addressBehind(link);
    const id = link.split("/").at(-1) ?? "";
    const token = new URL(address).searchParams.get("token") ?? "";
    const { rows } = await h.sql(
      "select identifier, value from verifications where identifier like 'email-link:%'",
    );
    const stored = JSON.stringify(rows);
    expect(rows.length).toBeGreaterThan(0);
    expect(stored).not.toContain(id);
    expect(stored).not.toContain(token);
    expect(stored).not.toContain("magic-link");
  });

  it("sends an unknown, malformed or altered link to the login page", async () => {
    const open = async (target: string) => {
      const response = await h.auth.handler(new Request(target, { redirect: "manual" }));
      return { status: response.status, location: response.headers.get("location") };
    };
    const login = { status: 302, location: `${BASE_URL}/login` };
    expect(await open(`${BASE_URL}/api/auth/l/${"A".repeat(22)}`)).toEqual(login);
    expect(await open(`${BASE_URL}/api/auth/l/short`)).toEqual(login);

    await h.sql(
      "update verifications set value = 'AAAA' || substr(value, 5) where identifier like 'email-link:%'",
    );
    expect(await open(link)).toEqual(login);
  });
});
