// The screenshots themselves, one function per server setup (run.ts starts each). Every page
// is a 1280×800 window at 1.5× (1920×1200 pixels), light, UTC, still (reduced motion).
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContextOptions,
  type Locator,
  type Page,
  request,
} from "playwright";

const say = (line: string) => process.stdout.write(`${line}\n`);

export type Capture = {
  browser: Browser;
  /** The auth server, behind the TLS proxy. */
  auth: string;
  admin: { email: string; password: string };
  /** Where the raw PNGs go. */
  out: string;
  /** Where the SMTP sink keeps what it was sent. */
  mail: string;
  /** The CRM client's ID, for its consent screen. */
  crmClientId: string;
  /** Only these shots, when given. */
  only: Set<string> | undefined;
  /** Globex's SAML identity provider's metadata, made for the run (run.ts). */
  samlMetadata?: string;
};

/** The URI the MCP server's resource is listed under, marked mcp in OAUTH_RESOURCES. */
export const MCP_RESOURCE = "https://mcp.localtest.me/mcp";
export const CRM_RESOURCE = "https://crm.localtest.me";

/** The address the sessions list shows: a documentation one (RFC 5737), passed on by the proxy. */
const FORWARDED = { "x-forwarded-for": "203.0.113.50" };

const CONTEXT: BrowserContextOptions = {
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1.5,
  ignoreHTTPSErrors: true,
  reducedMotion: "reduce",
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  extraHTTPHeaders: FORWARDED,
};

const field = (scope: Page | Locator, name: string) =>
  scope.getByRole("textbox", { name, exact: true });

async function visible(locator: Locator): Promise<void> {
  await locator.first().waitFor({ state: "visible", timeout: 30_000 });
}

/** Waits for the page to be done: requests, fonts, and the pointer out of the way. */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
}

async function shoot(
  c: Capture,
  target: Page | Locator,
  name: string,
  options: { fullPage?: boolean } = {},
): Promise<void> {
  if (c.only && !c.only.has(name)) return;
  await target.screenshot({ path: join(c.out, `${name}.png`), animations: "disabled", ...options });
  say(`  ${name}`);
}

/** Presses `trigger` until `dialog` shows: a press before React hydrates does nothing. */
async function openDialog(trigger: Locator, dialog: Locator): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    await trigger.click();
    try {
      await dialog.waitFor({ state: "visible", timeout: 1_000 });
      return;
    } catch {
      // not hydrated yet
    }
  }
  throw new Error("The dialog didn't open.");
}

async function signIn(c: Capture, page: Page): Promise<void> {
  await page.goto(`${c.auth}/login`);
  await field(page, "Email").fill(c.admin.email);
  await field(page, "Password").fill(c.admin.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(`${c.auth}/account/security`);
}

/** An authorization request with PKCE, for the consent screen it leads to. */
function authorizeUrl(
  c: Capture,
  query: { clientId: string; redirectUri: string; scope: string; resource: string },
): string {
  const url = new URL(`${c.auth}/api/auth/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: query.clientId,
    redirect_uri: query.redirectUri,
    scope: query.scope,
    state: "screenshots",
    code_challenge: createHash("sha256")
      .update(randomBytes(32).toString("base64url"))
      .digest("base64url"),
    code_challenge_method: "S256",
    resource: query.resource,
  }).toString();
  return url.toString();
}

async function consent(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await visible(page.getByRole("heading", { name: /^Allow .+ to use your account\?$/ }));
  await settle(page);
}

/** Everything without social sign-in or MCP: the sign-in page, the admin, consent, the email. */
export async function capturePlain(c: Capture): Promise<void> {
  const page = await (await c.browser.newContext(CONTEXT)).newPage();

  await page.goto(`${c.auth}/login`);
  await settle(page);
  await shoot(c, page, "sign-in");

  await signIn(c, page);

  await page.goto(`${c.auth}/admin/clients`);
  await visible(page.getByRole("row", { name: /Nightly jobs/ }));
  await settle(page);
  await shoot(c, page, "admin-clients");

  // A new client, as an admin fills it in, then its secret. In a taller window, so the dialog
  // shows whole rather than scrolled to its APIs.
  await page.setViewportSize({ width: 1280, height: 1000 });
  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "New client" }), dialog);
  await field(dialog, "Name").fill("Sajan's Org Billing");
  await dialog.getByRole("radio", { name: /^Confidential/ }).click();
  await field(dialog, "Redirect URIs").fill("https://billing.localtest.me/callback");
  await dialog.getByRole("checkbox", { name: "https://crm.localtest.me" }).click();
  await dialog.getByRole("checkbox", { name: "crm", exact: true }).click();
  await page.waitForTimeout(400);
  await shoot(c, dialog, "new-client");
  await dialog.getByRole("button", { name: "Create client" }).click();
  await visible(dialog.getByRole("heading", { name: "Sajan's Org Billing is ready" }));
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await shoot(c, dialog, "client-secret");
  await dialog.getByRole("button", { name: "Done" }).click();

  // A service: client credentials, no redirect URIs, at least one API scope. Not created.
  await openDialog(page.getByRole("button", { name: "New client" }), dialog);
  await field(dialog, "Name").fill("Sajan's Org Reports");
  await dialog.getByRole("radio", { name: /^Service/ }).click();
  await dialog.getByRole("checkbox", { name: "https://crm.localtest.me" }).click();
  await dialog.getByRole("checkbox", { name: "crm", exact: true }).click();
  await page.waitForTimeout(400);
  await shoot(c, dialog, "new-service");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`${c.auth}/account/security/sessions`);
  await visible(page.getByText("This device"));
  await settle(page);
  await shoot(c, page, "sessions");

  await page.goto(`${c.auth}/admin/users?q=ada%40example.com`);
  await page.getByRole("link", { name: "Ada Lovelace", exact: true }).click();
  await visible(page.getByRole("heading", { level: 1, name: "Ada Lovelace" }));
  await visible(page.getByText("Two-factor reset"));
  await visible(page.getByRole("list", { name: "Apps with access" }));
  await visible(page.getByRole("table", { name: "Recent activity, newest first" }));
  await settle(page);
  await shoot(c, page, "admin-user", { fullPage: true });

  await page.goto(`${c.auth}/admin/activity`);
  await visible(page.getByRole("table", { name: "Activity, newest first" }));
  await settle(page);
  await shoot(c, page, "admin-activity", { fullPage: true });

  await page.goto(`${c.auth}/admin/clients`);
  await page.getByRole("link", { name: "Sajan's Org CRM", exact: true }).click();
  await visible(page.getByRole("heading", { level: 1, name: "Sajan's Org CRM" }));
  await visible(page.getByRole("table", { name: "Recent activity, newest first" }));
  await settle(page);
  await shoot(c, page, "client-page", { fullPage: true });

  await consent(
    page,
    authorizeUrl(c, {
      clientId: c.crmClientId,
      redirectUri: "https://app.localtest.me/callback",
      scope: "openid profile email crm",
      resource: CRM_RESOURCE,
    }),
  );
  await shoot(c, page, "consent");

  // The reset email, as the server sent it to the sink, drawn on its own.
  const before = new Set(readdirSync(c.mail));
  const guest = await (await c.browser.newContext(CONTEXT)).newPage();
  await guest.goto(`${c.auth}/forgot-password`);
  await field(guest, "Email").fill(c.admin.email);
  await guest.getByRole("button", { name: "Send reset link" }).click();
  let mail = "";
  for (let i = 0; i < 40 && !mail; i++) {
    await guest.waitForTimeout(250);
    mail = readdirSync(c.mail).find((file) => !before.has(file)) ?? "";
  }
  if (!mail) throw new Error("No email reached the sink.");
  const view = await (
    await c.browser.newContext({ ...CONTEXT, viewport: { width: 760, height: 640 } })
  ).newPage();
  await view.setContent(htmlOf(readFileSync(join(c.mail, mail), "utf8")), { waitUntil: "load" });
  await view.waitForTimeout(300);
  await shoot(c, view, "email");
}

/** The sign-in page with Google, Microsoft and GitHub on. */
export async function captureSocial(c: Capture): Promise<void> {
  const page = await (await c.browser.newContext(CONTEXT)).newPage();
  await page.goto(`${c.auth}/login`);
  await visible(page.getByRole("button", { name: /Google/ }));
  await settle(page);
  await shoot(c, page, "social-sign-in");
}

/**
 * MCP, with CLIENT_REGISTRATION=token: an admin makes a registration token, an MCP client
 * (a desktop agent: no secret, a loopback redirect) registers itself with it and asks the
 * person, and the clients page then shows the token, the registered client and the MCP
 * server's token exchange.
 */
export async function captureMcp(c: Capture): Promise<void> {
  const page = await (await c.browser.newContext(CONTEXT)).newPage();
  await signIn(c, page);

  await page.goto(`${c.auth}/admin/clients`);
  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "New token" }), dialog);
  await field(dialog, "Name").fill("Agents for the team");
  await dialog.getByRole("button", { name: "Create token" }).click();
  await visible(dialog.getByRole("heading", { name: "Agents for the team is ready" }));
  const token = (await dialog.locator("code").first().textContent())?.trim() ?? "";
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await shoot(c, dialog, "registration-token");
  await dialog.getByRole("button", { name: "Done" }).click();

  // As a desktop MCP client registers: no application_type, no secret, a loopback redirect.
  const redirectUri = "http://127.0.0.1:33418/callback";
  const api = await request.newContext({ ignoreHTTPSErrors: true, extraHTTPHeaders: FORWARDED });
  const registered = await api.post(`${c.auth}/api/auth/oauth2/register`, {
    headers: { authorization: `Bearer ${token}` },
    data: {
      client_name: "Desktop agent",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
  });
  if (registered.status() !== 201) {
    throw new Error(`Registration failed: ${registered.status()} ${await registered.text()}`);
  }
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  await api.dispose();

  await consent(
    page,
    authorizeUrl(c, { clientId, redirectUri, scope: "crm", resource: MCP_RESOURCE }),
  );
  await shoot(c, page, "mcp-consent");

  await page.goto(`${c.auth}/admin/clients`);
  await visible(page.getByText("Registered", { exact: true }));
  await settle(page);
  await shoot(c, page, "mcp-clients", { fullPage: true });
}

/**
 * The management API, with MANAGEMENT_API=true: the requests screen with what the billing
 * console asked for (data/management-requests.sql), an approval and a denial, each with a note
 * for the service, and the decided view after them.
 */
export async function captureManagement(c: Capture): Promise<void> {
  const page = await (await c.browser.newContext(CONTEXT)).newPage();
  await signIn(c, page);
  await page.goto(`${c.auth}/admin/requests`);
  await visible(page.getByRole("heading", { level: 1, name: "Requests" }));
  await visible(page.getByRole("button", { name: /^Approve: Disable Alan Turing/ }));
  await settle(page);
  await shoot(c, page, "admin-requests", { fullPage: true });

  const dialog = page.getByRole("dialog");
  const decide = async (
    trigger: RegExp,
    note: string,
    submit: string,
    name: string,
    toast: string,
  ) => {
    await openDialog(page.getByRole("button", { name: trigger }), dialog);
    await field(dialog, "Note").fill(note);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await shoot(c, dialog, name);
    await dialog.getByRole("button", { name: submit, exact: true }).click();
    await visible(page.getByText(toast, { exact: true }));
    await dialog.waitFor({ state: "hidden" });
  };
  await decide(
    /^Approve: Disable Alan Turing/,
    "Confirmed with finance: invoice 2041 was charged back",
    "Approve and disable",
    "admin-request-approve",
    "Approved and done",
  );
  await decide(
    /^Deny: Sign out Ada Lovelace everywhere/,
    "Ada found the laptop, so there's no need to sign her out",
    "Deny request",
    "admin-request-deny",
    "Request denied",
  );

  await page.goto(`${c.auth}/admin/requests?view=decided`);
  await visible(page.getByText("Note: Ada found the laptop", { exact: false }));
  await settle(page);
  await shoot(c, page, "admin-requests-decided", { fullPage: true });
}

/**
 * Single sign-on: Acme (OpenID Connect, verified and required) is in the database already; an
 * admin adds Globex from its SAML metadata, which asks for signed requests, and opens its page.
 * Then the sign-in page for people whose company signs them in.
 */
export async function captureSso(c: Capture): Promise<void> {
  if (!c.samlMetadata) throw new Error("No SAML metadata for Globex.");
  const page = await (await c.browser.newContext(CONTEXT)).newPage();
  await signIn(c, page);
  await page.goto(`${c.auth}/admin/sso`);
  await visible(page.getByRole("heading", { level: 1, name: "Single sign-on" }));

  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "New provider" }), dialog);
  await field(dialog, "Name").fill("Globex");
  await dialog.getByRole("radio", { name: /^SAML/ }).click();
  await field(dialog, "Or the metadata XML").fill(c.samlMetadata);
  await field(dialog, "Email domains").fill("globex.com");
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await shoot(c, dialog, "new-sso-provider");
  await dialog.getByRole("button", { name: "Add provider" }).click();
  await visible(dialog.getByRole("heading", { name: "Globex is added" }));
  await dialog.getByRole("link", { name: "Open Globex" }).click();
  await page.waitForURL(`${c.auth}/admin/sso/globex`);
  await visible(page.getByRole("heading", { level: 1, name: "Globex" }));
  await settle(page);
  await shoot(c, page, "sso-provider");

  const setup = page
    .getByRole("heading", { name: "In the identity provider" })
    .locator(
      "xpath=ancestor::div[contains(concat(' ', normalize-space(@class), ' '), ' nuv-card ')][1]",
    );
  // Taller than the window: a taller window, or the sticky bar lands in the middle of it.
  await page.setViewportSize({ width: 1280, height: 1600 });
  await setup.scrollIntoViewIfNeeded();
  await settle(page);
  await shoot(c, setup, "sso-provider-saml");
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`${c.auth}/admin/sso`);
  await visible(page.getByRole("link", { name: /^Globex/ }));
  await settle(page);
  await shoot(c, page, "admin-sso");

  const guest = await (await c.browser.newContext(CONTEXT)).newPage();
  await guest.goto(`${c.auth}/login/sso`);
  await field(guest, "Work email").fill("katherine@acme.com");
  await settle(guest);
  await shoot(c, guest, "sso-sign-in");
}

/** The HTML part of a message, quoted-printable or base64 decoded. */
function htmlOf(message: string): string {
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(message)?.[1];
  const parts = boundary ? message.split(`--${boundary}`) : [message];
  const part = parts.find((p) => /content-type:\s*text\/html/i.test(p));
  if (!part) throw new Error("The email has no HTML part.");
  const split = part.search(/\r?\n\r?\n/);
  const headers = part.slice(0, split);
  const body = part.slice(split).trim();
  if (/content-transfer-encoding:\s*base64/i.test(headers)) {
    return Buffer.from(body, "base64").toString("utf8");
  }
  if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
    const bytes = body
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-F]{2})/gi, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
    return Buffer.from(bytes, "latin1").toString("utf8");
  }
  return body;
}

/**
 * The admin area, with the requests and providers loaded (run.ts): an admin adds the billing
 * console's origin beside the deployment's two (TRUSTED_ORIGINS, locked), then the overview,
 * with the management API on, so Requests has its card, and the Languages screen.
 */
export async function captureAdmin(c: Capture): Promise<void> {
  const page = await (await c.browser.newContext(CONTEXT)).newPage();
  await signIn(c, page);
  await page.goto(`${c.auth}/admin/origins`);
  await visible(page.getByRole("heading", { level: 1, name: "Trusted origins" }));

  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "Add origin" }), dialog);
  await field(dialog, "Origin").fill("https://billing.localtest.me");
  await field(dialog, "Label").fill("Billing console");
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await shoot(c, dialog, "add-origin");
  await dialog.getByRole("button", { name: "Add origin" }).click();
  await dialog.waitFor({ state: "hidden" });
  await visible(page.getByRole("rowheader", { name: /billing\.localtest\.me/ }));
  // The toast saying it's trusted would cover the table's end: wait for it to go.
  await page
    .getByText("https://billing.localtest.me is trusted now.", { exact: true })
    .waitFor({ state: "hidden", timeout: 30_000 });
  await settle(page);
  await shoot(c, page, "admin-origins", { fullPage: true });

  // A window as tall as the six cards, not a full-page shot: the sidebar is one window tall,
  // so on a longer image its edge would stop halfway down.
  await page.setViewportSize({ width: 1280, height: 1380 });
  await page.goto(`${c.auth}/admin`);
  await visible(page.getByRole("heading", { level: 2, name: "Languages" }));
  await settle(page);
  await shoot(c, page, "admin-overview");

  // The Languages screen, with all three on (LOCALES in run.ts) and English the default.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${c.auth}/admin/languages`);
  await visible(page.getByRole("heading", { level: 1, name: "Languages" }));
  await settle(page);
  await shoot(c, page, "admin-languages");
}

/**
 * Directory sync on /admin/organizations: the token an admin makes for Initech, shown once, then
 * the row once Initech's identity provider has used it (two people and a group pushed over SCIM).
 */
export async function captureDirectory(c: Capture): Promise<void> {
  const page = await (await c.browser.newContext(CONTEXT)).newPage();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await signIn(c, page);
  await page.goto(`${c.auth}/admin/organizations`);
  await visible(page.getByRole("heading", { level: 1, name: "Organizations" }));
  const initech = page
    .getByRole("list", { name: "Organizations" })
    .locator(":scope > *")
    .filter({ hasText: "Initech" });

  const dialog = page.getByRole("dialog");
  await openDialog(initech.getByRole("button", { name: "Make a token" }), dialog);
  await dialog.getByRole("button", { name: "Make the token" }).click();
  const token = dialog
    .getByRole("button", { name: "Copy the directory sync token" })
    .locator("xpath=..")
    .locator("code");
  await visible(token);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await shoot(c, dialog, "directory-token");
  const bearer = (await token.textContent()) ?? "";

  // Initech's identity provider, as Okta or Entra ID would: two people, then a group of them.
  // A client of its own, without the browser's session cookie, as the identity provider has.
  const idp = await request.newContext({ ignoreHTTPSErrors: true });
  const scim = async (path: string, body: unknown) => {
    const answer = await idp.post(`${c.auth}/api/auth/scim/v2${path}`, {
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/scim+json" },
      data: body,
    });
    if (!answer.ok()) throw new Error(`SCIM ${path}: ${answer.status()} ${await answer.text()}`);
    return (await answer.json()) as { id: string };
  };
  const person = (given: string, family: string) =>
    scim("/Users", {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: `${given.toLowerCase()}@initech.com`,
      name: { givenName: given, familyName: family },
      emails: [{ value: `${given.toLowerCase()}@initech.com`, primary: true }],
      active: true,
    });
  const members = [await person("Peter", "Gibbons"), await person("Joanna", "Mitchell")];
  await scim("/Groups", {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
    displayName: "Engineering",
    members: members.map(({ id }) => ({ value: id })),
  });
  await idp.dispose();

  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.reload();
  await visible(initech.getByText(/Directory sync, last used/));
  await settle(page);
  await shoot(c, page, "admin-organizations", { fullPage: true });
}

/**
 * Webhooks on /admin/webhooks: the list with the billing console's webhook (data/webhooks.sql),
 * Add webhook filled in for the nightly jobs with one event's payload open (not sent: the
 * production image sends only to a public https address), and the webhook's deliveries.
 */
export async function captureWebhooks(c: Capture): Promise<void> {
  const page = await (await c.browser.newContext(CONTEXT)).newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(c, page);
  await page.goto(`${c.auth}/admin/webhooks`);
  await visible(page.getByRole("link", { name: "https://billing.example.com/identity-events" }));
  await settle(page);
  await shoot(c, page, "admin-webhooks", { fullPage: true });

  await page.setViewportSize({ width: 1280, height: 1400 });
  const dialog = page.getByRole("dialog", { name: "Add a webhook" });
  await openDialog(page.getByRole("button", { name: "Add webhook" }), dialog);
  await dialog.getByRole("combobox", { name: "Service" }).selectOption({ label: "Nightly jobs" });
  await field(dialog, "URL").fill("https://jobs.example.com/identity-events");
  for (const event of ["user.disabled", "user.deleted"]) {
    await dialog.getByRole("checkbox", { name: event }).check();
  }
  await dialog.getByRole("button", { name: "Payload of user.deleted" }).click();
  await visible(dialog.getByLabel("What a receiver gets for user.deleted"));
  await settle(page);
  await shoot(c, dialog, "add-webhook");
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.getByRole("link", { name: "https://billing.example.com/identity-events" }).click();
  await visible(
    page.getByRole("heading", { level: 1, name: "https://billing.example.com/identity-events" }),
  );
  await settle(page);
  await shoot(c, page, "webhook-page", { fullPage: true });
}
