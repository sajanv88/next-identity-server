import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect, type Page, request } from "@playwright/test";
import { markOrganizationDomainVerified, removeOrganizationAt } from "../support/database";
import { APP_URL, AUTH_URL, ORGANIZATIONS_READY, SSO_IDP_URL } from "../support/env";
import { createAccount, randomIp } from "../support/people";
import { field, submitSignIn } from "../support/ui";
import { Given, Then, When, type World } from "./fixtures";

// The platform's part on the organization API, played by the seed's operator console once an
// admin makes it the platform, and the parts of an organization's admin (the setup page) and
// its people. Organizations are the platform's, under its own ids, so each company has a fixed
// one here. Keycloak plays Initech's identity provider (keycloak/sso-e2e-realm.json).

const COMPANIES = {
  Initech: { id: "0e2e0000-0000-4000-8000-00000000000a", domain: "initech.test" },
  Hooli: { id: "0e2e0000-0000-4000-8000-00000000000b", domain: "hooli.test" },
} as const;
const PEOPLE = { Ian: "ian@initech.test", Gavin: "gavin@hooli.test" } as const;
/** Every Keycloak user's password, in the realm file. */
const IDP_PASSWORD = "e2e-idp-password";
const MANAGEMENT = `${AUTH_URL}/api/auth/management`;

type Company = keyof typeof COMPANIES;

function companyOf(name: string) {
  const company = COMPANIES[name as Company];
  if (!company) throw new Error(`No company called ${name} here.`);
  return company;
}

function emailOf(name: string): string {
  const email = PEOPLE[name as keyof typeof PEOPLE];
  if (!email) throw new Error(`No one called ${name} here.`);
  return email;
}

function deviceOf(world: World): Page {
  if (!world.theirDevice) throw new Error("The organization's admin hasn't opened anything yet.");
  return world.theirDevice;
}

/** The platform's own token for the organization API, through client credentials. */
async function platform(): Promise<APIRequestContext> {
  const id = process.env.EXAMPLE_MANAGEMENT_CLIENT_ID ?? "";
  const secret = process.env.EXAMPLE_MANAGEMENT_CLIENT_SECRET ?? "";
  const api = await request.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  try {
    const response = await api.post(`${AUTH_URL}/api/auth/oauth2/token`, {
      headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
      form: {
        grant_type: "client_credentials",
        resource: MANAGEMENT,
        scope: "organizations:manage organizations:accounts",
      },
    });
    expect(response.status(), `platform token: ${await response.text()}`).toBe(200);
    const { access_token: token } = (await response.json()) as { access_token: string };
    return request.newContext({
      extraHTTPHeaders: {
        authorization: `Bearer ${token}`,
        "x-forwarded-for": randomIp(),
        "x-acting-user": "e2e-platform-admin",
      },
    });
  } finally {
    await api.dispose();
  }
}

type OrganizationView = {
  id: string;
  name: string;
  requireTwoFactor: boolean;
  domains: { domain: string; verified: boolean; record: { name: string; value: string } }[];
};

async function callPlatform(
  method: "GET" | "POST",
  path: string,
  data?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const api = await platform();
  try {
    const response = await api.fetch(`${MANAGEMENT}/organizations${path}`, {
      method,
      ...(data ? { data } : {}),
    });
    return { status: response.status(), body: (await response.json()) as Record<string, unknown> };
  } finally {
    await api.dispose();
  }
}

async function createOrganization(name: string): Promise<void> {
  const { id, domain } = companyOf(name);
  await removeOrganizationAt(domain);
  const made = await callPlatform("POST", "", { id, name, domains: [domain] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
}

async function readOrganization(name: string): Promise<OrganizationView> {
  const read = await callPlatform("GET", `/${companyOf(name).id}`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body.organization as OrganizationView;
}

/** Keycloak's form, then back to where the sign-in started. */
async function signInAtKeycloak(page: Page, email: string): Promise<void> {
  await page.waitForURL((url) => url.href.startsWith(new URL(SSO_IDP_URL).origin));
  await page.locator("#username").fill(email);
  await page.locator("#password").fill(IDP_PASSWORD);
  await page.locator("#kc-login").click();
}

Given("the organization API is set up", ({ $test }) => {
  $test.skip(
    !ORGANIZATIONS_READY,
    "Set MANAGEMENT_API=true and ORGANIZATION_API=true, then run `pnpm db:seed`, as e2e.yaml does.",
  );
});

When("I choose the operator console as the platform", async ({ page }) => {
  await page.goto("/admin/organizations");
  await page
    .getByRole("combobox", { name: "Platform client" })
    .selectOption(process.env.EXAMPLE_MANAGEMENT_CLIENT_ID ?? "");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/^Platform saved/).first()).toBeVisible();
});

// biome-ignore lint/correctness/noEmptyPattern: playwright-bdd passes the fixtures first; this step needs none.
When("the platform creates {word}, at its domain", async ({}, name: string) => {
  await createOrganization(name);
});

Then(
  "the platform reads {word} back, its domain waiting for a DNS record",
  // biome-ignore lint/correctness/noEmptyPattern: as above.
  async ({}, name: string) => {
    const organization = await readOrganization(name);
    expect(organization).toMatchObject({ id: companyOf(name).id, name });
    expect(organization.domains).toEqual([
      expect.objectContaining({ domain: companyOf(name).domain, verified: false }),
    ]);
    expect(organization.domains[0]?.record.name).toBe(`_next-identity.${companyOf(name).domain}`);
  },
);

When(
  "the platform gives {word}'s admin a setup link, which they open and start",
  async ({ world, newDevice }, name: string) => {
    const link = await callPlatform("POST", `/${companyOf(name).id}/setup-link`);
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    const { url } = link.body as { url: string };
    world.theirDevice = await newDevice();
    await world.theirDevice.goto(url);
    await expect(
      world.theirDevice.getByRole("heading", { name: `Set up company sign-in for ${name}` }),
    ).toBeVisible();
    await world.theirDevice.getByRole("button", { name: "Start" }).click();
    await expect(
      world.theirDevice.getByRole("heading", { name: `Company sign-in for ${name}` }),
    ).toBeVisible();
  },
);

Then(
  "they are asked to prove {word}'s domain with a DNS record",
  async ({ world }, name: string) => {
    const device = deviceOf(world);
    const { domain } = companyOf(name);
    await expect(device.getByText(domain, { exact: true })).toBeVisible();
    await expect(device.getByText("Waiting for its record", { exact: true })).toBeVisible();
    await device.getByRole("button", { name: "Check the records" }).click();
    await expect(
      device.getByText(new RegExp(`No matching record yet for ${domain}`)),
    ).toBeVisible();
  },
);

Given("{word}'s domain is proven", async ({ world }, name: string) => {
  await markOrganizationDomainVerified(companyOf(name).domain);
  if (world.theirDevice) {
    await world.theirDevice.reload();
    await expect(world.theirDevice.getByText("Proven", { exact: true })).toBeVisible();
  }
});

When("they add {word}'s OpenID Connect provider", async ({ world }, name: string) => {
  const device = deviceOf(world);
  const id = name.toLowerCase();
  await expect(device.getByText(`${AUTH_URL}/api/auth/sso/callback/${id}`)).toBeVisible();
  await field(device, "Name").fill(name);
  await field(device, "Issuer").fill(SSO_IDP_URL);
  await field(device, "Client ID").fill(`next-identity-${id}`);
  await device.locator('input[name="clientSecret"]').fill("e2e-oidc-client-secret");
  await device.getByRole("button", { name: "Add identity provider" }).click();
  await expect(device.getByRole("button", { name: "Test sign-in" })).toBeVisible();
});

When("they test signing in through it as {word}", async ({ world }, person: string) => {
  const device = deviceOf(world);
  await device.getByRole("button", { name: "Test sign-in" }).click();
  await signInAtKeycloak(device, emailOf(person));
});

Then("they are told the test sign-in worked", async ({ world }) => {
  const device = deviceOf(world);
  await expect(device).toHaveURL(new RegExp(`^${AUTH_URL}/setup\\?tested=`));
  await expect(device.getByText("The test sign-in worked")).toBeVisible();
});

When("they turn it on", async ({ world }) => {
  const device = deviceOf(world);
  await device.getByRole("button", { name: "Turn on", exact: true }).click();
  await expect(device).toHaveURL(`${AUTH_URL}/setup?done=on`);
  await expect(device.getByText("Your identity provider is on", { exact: true })).toBeVisible();
});

Then("{word}'s identity provider is on", async ({ world }, _name: string) => {
  const device = deviceOf(world);
  await device.reload();
  await expect(device.getByText("On", { exact: true })).toBeVisible();
  await expect(device.getByRole("button", { name: "Test sign-in" })).toHaveCount(0);
});

When("the example app signs someone in for {word}", async ({ page }, name: string) => {
  await page.goto(`${APP_URL}/oidc/login?organization=${companyOf(name).id}`);
  await expect(page).toHaveURL(new RegExp(`^${AUTH_URL}/login\\?`));
});

Then(
  "the sign-in page is for {word}, and offers to sign in with it",
  async ({ page }, name: string) => {
    await expect(page.getByText(new RegExp(`account for ${name}\\.`))).toBeVisible();
    await expect(page.getByRole("button", { name: `Sign in with ${name}` })).toBeVisible();
  },
);

When("{word} signs in with {word}", async ({ page }, person: string, name: string) => {
  await page.getByRole("button", { name: `Sign in with ${name}` }).click();
  await signInAtKeycloak(page, emailOf(person));
  await page.waitForURL((url) => url.pathname === "/consent" || url.origin === APP_URL);
  if (new URL(page.url()).pathname === "/consent") {
    await page.getByRole("button", { name: "Allow" }).click();
  }
});

Then(
  "the example app has signed {word} in through {word}",
  async ({ page }, person: string, name: string) => {
    await expect(page).toHaveURL(`${APP_URL}/me`);
    await expect(page.getByText(emailOf(person), { exact: true }).first()).toBeVisible();
    const claims = page.getByLabel("ID token claims");
    await expect(claims.getByRole("row").filter({ hasText: "sso_org" })).toContainText(
      companyOf(name).id,
    );
    await expect(claims.getByRole("row").filter({ hasText: "auth_methods" })).toContainText(
      '["fed"]',
    );
  },
);

Given(
  "{word} from {word} has signed up with a password",
  async ({ world, mailbox }, person: string, _company: string) => {
    world.someone = await createAccount(mailbox, {
      name: `${person} E2E`,
      email: emailOf(person),
      password: `pw-${randomUUID()}`,
    });
  },
);

// biome-ignore lint/correctness/noEmptyPattern: as above.
When("the platform requires two-factor of {word}", async ({}, name: string) => {
  const saved = await callPlatform("POST", `/${companyOf(name).id}/settings`, {
    requireTwoFactor: true,
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect((await readOrganization(name)).requireTwoFactor).toBe(true);
});

Then(
  "{word} signs in with a password and must set up two-factor first",
  async ({ world, newDevice }, person: string) => {
    if (!world.someone) throw new Error(`${person} has no password here yet.`);
    const device = await newDevice();
    await submitSignIn(device, world.someone.email, world.someone.password);
    await expect(device).toHaveURL(`${AUTH_URL}/account/security/two-factor`);
    await expect(device.getByText(/^Your account requires it\./)).toBeVisible();
    await device.goto("/account/security/sessions");
    await expect(device).toHaveURL(`${AUTH_URL}/account/security/two-factor`);
  },
);
