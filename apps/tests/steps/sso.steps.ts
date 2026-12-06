import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect, type Page, request } from "@playwright/test";
import {
  emailVerified,
  markSsoDomainVerified,
  removeSsoProvider,
  removeUser,
} from "../support/database";
import { APP_URL, AUTH_URL, SSO_IDP_URL } from "../support/env";
import { createAccount } from "../support/people";
import { expectSignedIn, expectSignedOut, field, openDialog, submitSignIn } from "../support/ui";
import { Given, Then, When, type World } from "./fixtures";

// The admin's part on /admin/sso, and the companies' people signing in through Keycloak, which
// e2e.yaml starts from keycloak/sso-e2e-realm.json. Its clients expect the providers' ids
// `acme` and `globex`, so a provider an earlier local run left is removed before it's added.

const COMPANIES = { Acme: "acme", Globex: "globex" } as const;
const PEOPLE = { Ada: "ada@acme.test", Pat: "pat@acme.test", Grace: "grace@globex.test" } as const;
/** Every Keycloak user's password, in the realm file. */
const IDP_PASSWORD = "e2e-idp-password";

type Company = keyof typeof COMPANIES;
type Someone = keyof typeof PEOPLE;

function providerId(company: string): string {
  const id = COMPANIES[company as Company];
  if (!id) throw new Error(`No company called ${company} in the realm.`);
  return id;
}

function emailOf(name: string): string {
  const email = PEOPLE[name as Someone];
  if (!email) throw new Error(`No one called ${name} in the realm.`);
  return email;
}

function deviceOf(world: World): Page {
  if (!world.theirDevice) throw new Error("No one has signed in on a device yet.");
  return world.theirDevice;
}

async function addProvider(
  page: Page,
  name: Company,
  fill: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>,
): Promise<void> {
  await removeSsoProvider(providerId(name));
  await page.goto("/admin/sso");
  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "New provider" }).first(), dialog);
  await field(dialog, "Name").fill(name);
  await fill(dialog);
  await field(dialog, "Email domains").fill(`${providerId(name)}.test`);
  await dialog.getByRole("button", { name: "Add provider" }).click();
  await expect(dialog.getByRole("heading", { name: `${name} is added` })).toBeVisible();
  await dialog.getByRole("link", { name: `Open ${name}` }).click();
  await expect(page).toHaveURL(`${AUTH_URL}/admin/sso/${providerId(name)}`);
}

/** From the sign-in page to the company's: the work email, then Keycloak's own form. */
async function signInThroughCompany(page: Page, email: string): Promise<void> {
  await page.getByRole("link", { name: "Sign in with single sign-on" }).click();
  await field(page, "Work email").fill(email);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((url) => url.href.startsWith(new URL(SSO_IDP_URL).origin));
  await page.locator("#username").fill(email);
  await page.locator("#password").fill(IDP_PASSWORD);
  await page.locator("#kc-login").click();
}

/** Back from the company, into the example app: through consent, the first time. */
async function backToTheApp(page: Page): Promise<void> {
  await page.waitForURL((url) => url.pathname === "/consent" || url.origin === APP_URL);
  if (new URL(page.url()).pathname === "/consent") {
    await page.getByRole("button", { name: "Allow" }).click();
  }
}

/** Keycloak's admin API, as the company's IdP admin uses it: its bootstrap admin, from e2e.yaml. */
async function keycloakAdmin(): Promise<APIRequestContext> {
  const origin = new URL(SSO_IDP_URL).origin;
  const api = await request.newContext({ baseURL: origin });
  const token = await api.post("/realms/master/protocol/openid-connect/token", {
    form: {
      grant_type: "password",
      client_id: "admin-cli",
      username: process.env.SSO_IDP_ADMIN_USERNAME ?? "admin",
      password: process.env.SSO_IDP_ADMIN_PASSWORD ?? "",
    },
  });
  expect(token.ok(), `Keycloak admin token: ${await token.text()}`).toBe(true);
  const { access_token: accessToken } = (await token.json()) as { access_token: string };
  await api.dispose();
  return request.newContext({
    baseURL: origin,
    extraHTTPHeaders: { authorization: `Bearer ${accessToken}` },
  });
}

async function setProviderOption(page: Page, company: string, option: string, on: boolean) {
  await page.goto(`/admin/sso/${providerId(company)}`);
  const checkbox = page.getByRole("checkbox", { name: option, exact: true });
  await checkbox.setChecked(on);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Settings saved", { exact: true })).toBeVisible();
}

Given("Keycloak plays the companies' identity providers", ({ $test }) => {
  $test.skip(
    !SSO_IDP_URL,
    "Start Keycloak from apps/tests/keycloak and set SSO_IDP_URL, as e2e.yaml does.",
  );
});

When("I add Acme's OpenID Connect provider", async ({ page }) => {
  await addProvider(page, "Acme", async (dialog) => {
    await field(dialog, "Issuer").fill(SSO_IDP_URL);
    await field(dialog, "Client ID").fill("next-identity-acme");
    await dialog.locator('input[name="clientSecret"]').fill("e2e-oidc-client-secret");
  });
});

When("I add Globex's SAML provider from its metadata URL", async ({ page }) => {
  await addProvider(page, "Globex", async (dialog) => {
    await dialog.getByRole("radio", { name: /^SAML/ }).click();
    await field(dialog, "Metadata URL").fill(`${SSO_IDP_URL}/protocol/saml/descriptor`);
  });
});

Then("its page gives the redirect URI for Acme's identity provider", async ({ page }) => {
  await expect(page.getByText(`${AUTH_URL}/api/auth/sso/callback/acme`)).toBeVisible();
  await expect(page.getByText("Not verified", { exact: true })).toBeVisible();
});

Then(
  "its page gives the ACS URL and the entity ID for Globex's identity provider",
  async ({ page }) => {
    await expect(page.getByText(`${AUTH_URL}/api/auth/sso/saml2/sp/acs/globex`)).toBeVisible();
    await expect(
      page.getByText(`${AUTH_URL}/api/auth/sso/saml2/sp/metadata?providerId=globex`).first(),
    ).toBeVisible();
    await expect(page.getByText(SSO_IDP_URL, { exact: true })).toBeVisible();
  },
);

Given("Globex's identity provider checks our signed requests", async () => {
  // What Globex's admin does with our metadata: its certificate, for checking our requests.
  const metadata = await (
    await fetch(`${AUTH_URL}/api/auth/sso/saml2/sp/metadata?providerId=globex`)
  ).text();
  const certificate = /<(?:\w+:)?X509Certificate>([^<]+)</.exec(metadata)?.[1]?.replace(/\s+/g, "");
  expect(certificate, "our metadata names a signing certificate").toBeTruthy();

  const realm = new URL(SSO_IDP_URL).pathname.split("/").pop() ?? "";
  const admin = await keycloakAdmin();
  try {
    const clientId = `${AUTH_URL}/api/auth/sso/saml2/sp/metadata?providerId=globex`;
    const found = await admin.get(`/admin/realms/${realm}/clients`, { params: { clientId } });
    const [client] = (await found.json()) as { id: string; attributes: Record<string, string> }[];
    if (!client) throw new Error("Keycloak has no client for Globex.");
    const updated = await admin.put(`/admin/realms/${realm}/clients/${client.id}`, {
      data: {
        ...client,
        attributes: {
          ...client.attributes,
          "saml.client.signature": "true",
          "saml.signing.certificate": certificate,
        },
      },
    });
    expect(updated.ok(), `Keycloak client update: ${await updated.text()}`).toBe(true);
  } finally {
    await admin.dispose();
  }
});

When("I check its domain's DNS record", async ({ page }) => {
  await page.getByRole("button", { name: "Check the records" }).click();
});

Then("I am told the record isn't there yet", async ({ page }) => {
  await expect(page.getByText(/No matching record yet for acme\.test/)).toBeVisible();
});

Then("nobody can sign in with single sign-on as someone from Acme", async ({ newDevice }) => {
  const device = await newDevice();
  await device.goto("/login/sso");
  await field(device, "Work email").fill(PEOPLE.Ada);
  await device.getByRole("button", { name: "Continue" }).click();
  await expect(
    device.getByText("Your organization doesn't sign in here with single sign-on."),
  ).toBeVisible();
});

// biome-ignore lint/correctness/noEmptyPattern: playwright-bdd passes the fixtures first; this step needs none.
Given("{word}'s domain is verified", async ({}, company: string) => {
  await markSsoDomainVerified(providerId(company));
});

When("{word} signs in with single sign-on", async ({ world, newDevice }, name: string) => {
  world.theirDevice = await newDevice();
  await world.theirDevice.goto("/login");
  await signInThroughCompany(world.theirDevice, emailOf(name));
});

Given(
  "{word} is signed in with single sign-on on her device",
  async ({ world, newDevice }, name: string) => {
    world.theirDevice = await newDevice();
    await world.theirDevice.goto("/login");
    await signInThroughCompany(world.theirDevice, emailOf(name));
    await expectSignedIn(world.theirDevice, emailOf(name));
  },
);

Then("{word} is signed in, with her company email confirmed", async ({ world }, name: string) => {
  await expectSignedIn(deviceOf(world), emailOf(name));
  expect(await emailVerified(emailOf(name))).toBe(true);
});

When("Ada signs in to the example app with single sign-on", async ({ page }) => {
  await page.goto(APP_URL);
  await page.getByRole("link", { name: "Sign in with OIDC" }).click();
  await expect(page).toHaveURL(new RegExp(`^${AUTH_URL}/login`));
  await signInThroughCompany(page, PEOPLE.Ada);
  await backToTheApp(page);
});

When("the example app signs Ada in with her email as the login hint", async ({ page, world }) => {
  world.shown = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) world.shown?.push(frame.url());
  });
  await page.goto(`${APP_URL}/oidc/login?login_hint=${encodeURIComponent(PEOPLE.Ada)}`);
});

Then("Ada goes straight to Acme's sign-in page, without this server's", async ({ page, world }) => {
  await page.waitForURL((url) => url.href.startsWith(new URL(SSO_IDP_URL).origin));
  await expect(page.locator("#username")).toHaveValue(PEOPLE.Ada);
  expect(world.shown?.filter((url) => url.startsWith(AUTH_URL))).toEqual([]);
});

When("Ada enters her company password", async ({ page }) => {
  await page.locator("#password").fill(IDP_PASSWORD);
  await page.locator("#kc-login").click();
  await backToTheApp(page);
});

Then("the example app has signed Ada in", async ({ page }) => {
  await expect(page).toHaveURL(`${APP_URL}/me`);
  await expect(page.getByText(PEOPLE.Ada, { exact: true }).first()).toBeVisible();
});

Given("Pat from Acme has a password here", async ({ world, mailbox }) => {
  await removeUser(PEOPLE.Pat);
  world.someone = await createAccount(mailbox, {
    name: "Pat Parker",
    email: PEOPLE.Pat,
    password: `pw-${randomUUID()}`,
  });
});

When("I require single sign-on of Acme", async ({ page }) => {
  await setProviderOption(page, "Acme", "Require single sign-on", true);
});

When("I turn off Globex's provider", async ({ page }) => {
  await setProviderOption(page, "Globex", "Enabled", false);
});

Then(
  "Pat is refused when signing in with the password, and told to use single sign-on",
  async ({ world, newDevice }) => {
    if (!world.someone) throw new Error("Pat has no password account yet.");
    const device = await newDevice();
    await submitSignIn(device, world.someone.email, world.someone.password);
    await expect(
      device.getByText("Your company signs you in here. Use Sign in with single sign-on instead."),
    ).toBeVisible();
    await expect(device).toHaveURL(new RegExp(`^${AUTH_URL}/login`));
  },
);

Then("{word}'s device is signed out", async ({ world }, _name: string) => {
  const device = deviceOf(world);
  await device.goto("/account/security");
  await expectSignedOut(device);
});
