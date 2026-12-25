import { type APIRequestContext, expect, request } from "@playwright/test";
import { AUTH_URL, DIRECTORY_READY } from "../support/env";
import { linkIn } from "../support/mailbox";
import { callPlatform, companyOf, emailOf } from "../support/organizations";
import { newPerson, randomIp } from "../support/people";
import { expectSignedIn, expectSignedOut, field, openDialog, submitSignIn } from "../support/ui";
import { Given, Then, When, type World } from "./fixtures";

// Directory sync (20-directory-sync.feature): an organization's admin makes its token on the
// setup page, and the steps play its identity provider with SCIM's own requests.

const SCIM = `${AUTH_URL}/api/auth/scim/v2`;
const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

function tokenOf(world: World): string {
  if (!world.directoryToken) throw new Error("The directory has no token yet.");
  return world.directoryToken;
}

function scimIdOf(world: World, name: string): string {
  const id = world.directoryUsers?.[name];
  if (!id) throw new Error(`The directory hasn't created ${name} yet.`);
  return id;
}

/** A request from the identity provider, with the organization's token. */
async function directory(
  world: World,
  method: "GET" | "POST" | "PATCH",
  path: string,
  data?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const api: APIRequestContext = await request.newContext({
    extraHTTPHeaders: {
      authorization: `Bearer ${tokenOf(world)}`,
      "content-type": "application/scim+json",
      "x-forwarded-for": randomIp(),
    },
  });
  try {
    const response = await api.fetch(`${SCIM}${path}`, {
      method,
      ...(data === undefined ? {} : { data: JSON.stringify(data) }),
    });
    const text = await response.text();
    return { status: response.status(), body: text ? JSON.parse(text) : {} };
  } finally {
    await api.dispose();
  }
}

const active = (value: boolean) => ({
  schemas: [PATCH_SCHEMA],
  Operations: [{ op: "replace", value: { active: value } }],
});

Given("directory sync is on", ({ $test }) => {
  $test.skip(!DIRECTORY_READY, "Set SCIM=true and SCIM_TOKEN_SECRET, as e2e.yaml does.");
});

When("they make {word}'s directory token", async ({ world }, name: string) => {
  const device = world.theirDevice;
  if (!device) throw new Error("The organization's admin hasn't opened the setup page.");
  await expect(device.getByRole("heading", { name: "4. Directory sync" })).toBeVisible();
  // One dialog: it asks first, then shows the token.
  const confirm = device.getByRole("dialog");
  await openDialog(device.getByRole("button", { name: "Make a token" }), confirm);
  await expect(confirm.getByRole("heading", { name: `Make ${name}'s token?` })).toBeVisible();
  await confirm.getByRole("button", { name: "Make the token" }).click();
});

Then("they are shown the SCIM base URL and the token, once", async ({ world }) => {
  const device = world.theirDevice;
  if (!device) throw new Error("The organization's admin hasn't opened the setup page.");
  const made = device.getByRole("dialog");
  const valueBeside = (label: string) =>
    made
      .getByRole("button", { name: `Copy ${label}` })
      .locator("xpath=..")
      .locator("code");
  await expect(valueBeside("the SCIM base URL")).toHaveText(SCIM);
  world.directoryToken = (await valueBeside("the directory sync token").textContent()) ?? "";
  expect(world.directoryToken.length).toBeGreaterThan(20);
  await expect(made.getByText("Copy the token now")).toBeVisible();
  await made.getByRole("button", { name: "Done" }).click();
  await device.reload();
  // Afterwards the page says a token is in force, and never shows it again.
  await expect(device.getByText(/A token is in force/)).toBeVisible();
  await expect(device.getByText(world.directoryToken)).toHaveCount(0);
});

Then("the token reaches {word}'s directory", async ({ world }, _name: string) => {
  expect((await directory(world, "GET", "/Users")).status).toBe(200);
});

Given("{word}'s directory has a token", async ({ world }, name: string) => {
  const made = await callPlatform("POST", `/${companyOf(name).id}/scim/token`);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  world.directoryToken = made.body.token as string;
});

When(
  "the directory creates {word} at {word}'s domain",
  async ({ world }, person: string, _company: string) => {
    const email = emailOf(person);
    const made = await directory(world, "POST", "/Users", {
      schemas: [USER_SCHEMA],
      userName: email,
      name: { givenName: person, familyName: "Directory" },
      emails: [{ value: email, primary: true, type: "work" }],
      active: true,
    });
    let id = made.body.id as string | undefined;
    // Already there (an earlier scenario made them): found by userName, as Okta does.
    if (made.status === 409) {
      const filter = encodeURIComponent(`userName eq "${email}"`);
      const found = await directory(world, "GET", `/Users?filter=${filter}`);
      id = (found.body.Resources as { id: string }[] | undefined)?.[0]?.id;
    } else {
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    if (!id) throw new Error(`The directory has no id for ${person}.`);
    world.directoryUsers = { ...world.directoryUsers, [person]: id };
  },
);

When(
  "{word} sets a password from a reset email and signs in on her device",
  async ({ world, mailbox, newDevice }, person: string) => {
    const email = emailOf(person);
    const device = await newDevice();
    await device.goto("/forgot-password");
    await field(device, "Email").fill(email);
    await device.getByRole("button", { name: "Send reset link" }).click();
    await expect(device.getByText("Check your email")).toBeVisible();
    const link = linkIn(
      await mailbox.next(email, "Reset your password"),
      "/api/auth/reset-password/",
    );
    const password = newPerson().password;
    await device.goto(link);
    await field(device, "New password").fill(password);
    await field(device, "Type it again").fill(password);
    await device.getByRole("button", { name: "Change password" }).click();
    await expect(device.getByText("Your password is changed")).toBeVisible();
    await submitSignIn(device, email, password);
    await expectSignedIn(device, email);
    world.someone = { name: person, email, password };
    world.theirDevice = device;
  },
);

When("the directory turns {word} off", async ({ world }, person: string) => {
  const off = await directory(world, "PATCH", `/Users/${scimIdOf(world, person)}`, active(false));
  expect(off.status, JSON.stringify(off.body)).toBe(200);
});

When("the directory turns {word} back on", async ({ world }, person: string) => {
  const on = await directory(world, "PATCH", `/Users/${scimIdOf(world, person)}`, active(true));
  expect(on.status, JSON.stringify(on.body)).toBe(200);
});

Then(
  "{word}'s device is signed out, and her sign-in is refused",
  async ({ world, newDevice }, _person: string) => {
    const device = world.theirDevice;
    const someone = world.someone;
    if (!device || !someone) throw new Error("No one signed in on a device of their own.");
    await device.goto("/account/security");
    await expectSignedOut(device);
    const again = await newDevice();
    await submitSignIn(again, someone.email, someone.password);
    await expect(again.getByText("This account is disabled.", { exact: false })).toBeVisible();
  },
);

Then("{word} can sign in again", async ({ world, newDevice }, _person: string) => {
  const someone = world.someone;
  if (!someone) throw new Error("No one has a password yet.");
  const device = await newDevice();
  await submitSignIn(device, someone.email, someone.password);
  await expectSignedIn(device, someone.email);
});

When(
  "the directory pushes an {word} group with {word} in it",
  async ({ world }, group: string, person: string) => {
    const made = await directory(world, "POST", "/Groups", {
      schemas: [GROUP_SCHEMA],
      displayName: group,
      externalId: `e2e-${group.toLowerCase()}`,
      members: [{ value: scimIdOf(world, person) }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  },
);

Then(
  "the platform reads {word} among {word}'s groups, with {word} as a member",
  // biome-ignore lint/correctness/noEmptyPattern: playwright-bdd passes the fixtures first; this step needs none.
  async ({}, group: string, company: string, person: string) => {
    const { id } = companyOf(company);
    const listed = await callPlatform("GET", `/${id}/groups`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const found = (listed.body.groups as { id: string; name: string }[]).find(
      (each) => each.name === group,
    );
    expect(found, `${group} among ${JSON.stringify(listed.body.groups)}`).toBeDefined();
    const members = await callPlatform("GET", `/${id}/groups/${found?.id}/members`);
    expect(members.status, JSON.stringify(members.body)).toBe(200);
    expect((members.body.accounts as { email: string }[]).map((a) => a.email)).toContain(
      emailOf(person),
    );
  },
);
