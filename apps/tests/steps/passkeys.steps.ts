import { expect, type Page } from "@playwright/test";
import { PASSKEYS_READY } from "../support/env";
import type { Mailbox } from "../support/mailbox";
import { addDevice } from "../support/passkeys";
import { createAccount, type Person } from "../support/people";
import { expectSignedIn, expectSignedOut, field, openDialog, submitSignIn } from "../support/ui";
import { Given, me, Then, When, type World } from "./fixtures";

const PASSKEY_NAME = "E2E laptop";

/** My profile's Add a passkey: the name and the password, then the device answers. */
async function addPasskey(page: Page, person: Person): Promise<void> {
  await page.goto("/account/security/passkeys");
  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "Add a passkey" }), dialog);
  await field(dialog, "Name").fill(PASSKEY_NAME);
  await dialog.getByLabel("Your password").fill(person.password);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("main").getByText(PASSKEY_NAME)).toBeVisible();
}

async function signOut(page: Page): Promise<void> {
  await page.goto("/account/security");
  await page.getByRole("banner").getByRole("button", { name: "Sign out", exact: true }).click();
  await expectSignedOut(page);
}

async function signInWithPasskey(page: Page): Promise<void> {
  if (!new URL(page.url()).pathname.startsWith("/login")) await page.goto("/login");
  await page.getByRole("button", { name: "Sign in with a passkey" }).click();
}

function someone(world: World): { person: Person; device: Page } {
  if (!world.someone || !world.theirDevice) throw new Error("No one with a passkey yet.");
  return { person: world.someone, device: world.theirDevice };
}

Given("passkeys are on", ({ $test }) => {
  $test.skip(!PASSKEYS_READY, "Set PASSKEYS=true for the auth server, as e2e.yaml does.");
});

async function signedInOnDevice(page: Page, world: World, mailbox: Mailbox, autofill: boolean) {
  await addDevice(page, { autofill });
  world.person = await createAccount(mailbox);
  await submitSignIn(page, world.person.email, world.person.password);
  await expectSignedIn(page, world.person.email);
}

Given("I am signed in on a device that can hold a passkey", async ({ page, world, mailbox }) => {
  await signedInOnDevice(page, world, mailbox, false);
});

Given(
  "I am signed in on a device that offers its passkeys in the email field",
  async ({ page, world, mailbox }) => {
    await signedInOnDevice(page, world, mailbox, true);
  },
);

Given("I have added a passkey", async ({ page, world }) => {
  await addPasskey(page, me(world));
});

Given("someone has added a passkey on their device", async ({ world, mailbox, newDevice }) => {
  const person = await createAccount(mailbox);
  const device = await newDevice();
  await addDevice(device);
  await submitSignIn(device, person.email, person.password);
  await expectSignedIn(device, person.email);
  await addPasskey(device, person);
  world.someone = person;
  world.theirDevice = device;
});

When("I add a passkey on my security page", async ({ page, world }) => {
  await addPasskey(page, me(world));
});

When("I sign out and pick my passkey from the email field", async ({ page }) => {
  await page.goto("/account/security");
  await page.getByRole("banner").getByRole("button", { name: "Sign out", exact: true }).click();
});

When("I sign out and sign in with my passkey", async ({ page }) => {
  await signOut(page);
  await signInWithPasskey(page);
});

When("I sign in with my passkey", async ({ page }) => {
  await signInWithPasskey(page);
});

When("I remove my passkey", async ({ page }) => {
  await page.goto("/account/security/passkeys");
  const dialog = page.getByRole("alertdialog");
  await openDialog(page.getByRole("main").getByRole("button", { name: "Remove" }), dialog);
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("You haven't added a passkey yet.")).toBeVisible();
});

When("I reset their two-factor authentication", async ({ page, world }) => {
  const { person } = someone(world);
  await page.goto(`/admin/users?q=${encodeURIComponent(person.email)}`);
  await page.getByRole("link", { name: person.name, exact: true }).click();
  await expect(page.getByText("They have a passkey.")).toBeVisible();
  const dialog = page.getByRole("alertdialog");
  await openDialog(
    page.getByRole("main").getByRole("button", { name: "Reset two-factor", exact: true }),
    dialog,
  );
  await dialog.getByRole("button", { name: "Reset two-factor", exact: true }).click();
  await expect(dialog).toBeHidden();
});

Then("my passkey is listed on my security page", async ({ page }) => {
  await page.goto("/account/security/passkeys");
  await expect(page.getByRole("main").getByText(PASSKEY_NAME)).toBeVisible();
  await expect(page.getByText("Password and Passkey").filter({ visible: true })).toBeVisible();
});

Then("I am told by email that a passkey was added", async ({ world, mailbox }) => {
  const email = await mailbox.next(me(world).email, "A passkey was added to your account");
  expect(email.text).toContain(PASSKEY_NAME);
});

Then("I am told this passkey isn't registered here", async ({ page }) => {
  await expect(
    page.getByText("This passkey isn't registered here.", { exact: false }),
  ).toBeVisible();
});

Then("they are told by email that their passkeys were removed", async ({ world, mailbox }) => {
  const { person } = someone(world);
  const email = await mailbox.next(person.email, "Two-factor authentication was turned off");
  expect(email.text).toContain("Your passkeys were removed too.");
});

Then("their passkey no longer signs them in", async ({ world }) => {
  const { device } = someone(world);
  await device.goto("/login");
  await signInWithPasskey(device);
  await expect(
    device.getByText("This passkey isn't registered here.", { exact: false }),
  ).toBeVisible();
});
