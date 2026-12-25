import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import type { DataTable } from "playwright-bdd";
import { APP_URL, AUTH_URL } from "../support/env";
import { createAccount, type Person } from "../support/people";
import { openDialog, submitSignIn } from "../support/ui";
import { Given, Then, When, type World } from "./fixtures";

// The activity log (19-activity.feature): what admins see on a person's page, an app's page
// and /admin/activity, and taking an app's access away.

const EXAMPLE_APP = "Example app";

function someoneOf(world: World): Person {
  if (!world.someone) throw new Error("No one yet: start with a Given about someone.");
  return world.someone;
}

function theirDeviceOf(world: World): Page {
  if (!world.theirDevice) throw new Error("They haven't used a device of their own yet.");
  return world.theirDevice;
}

/** Starts the example app's sign-in on `device`, landing on the auth server. */
async function startExampleSignIn(device: Page): Promise<void> {
  await device.goto(APP_URL);
  await device.getByRole("link", { name: "Sign in with OIDC" }).click();
  await expect(device).toHaveURL(new RegExp(`^${AUTH_URL}/`));
}

/**
 * The rows of an activity table, checked from the newest: events are written just after the
 * response, so the page is loaded again until they're there.
 */
async function expectActivity(page: Page, table: string, whats: string[]): Promise<void> {
  await expect(async () => {
    await page.reload();
    const rows = page.getByRole("table", { name: `${table}, newest first` }).locator("tbody tr");
    for (const [index, what] of whats.entries()) {
      await expect(rows.nth(index)).toContainText(what, { timeout: 2_000 });
    }
  }).toPass({ timeout: 30_000 });
}

/** The activity screen's filter, filled in and sent. */
async function showActivity(
  page: Page,
  filter: { email?: string; app?: string; outcome?: string },
) {
  await page.goto("/admin/activity");
  const form = page.getByRole("search", { name: "Activity" });
  if (filter.email) await form.getByRole("textbox", { name: "Person's email" }).fill(filter.email);
  if (filter.app) await form.getByRole("textbox", { name: "App's client ID" }).fill(filter.app);
  if (filter.outcome) {
    await form.getByRole("combobox", { name: "Outcome" }).selectOption({ label: filter.outcome });
  }
  await form.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(/\/admin\/activity\?/);
}

Given(
  "someone has signed in to the example app and allowed it",
  async ({ world, mailbox, newDevice }) => {
    world.someone = await createAccount(mailbox);
    world.theirDevice = await newDevice();
    await startExampleSignIn(world.theirDevice);
    await submitSignIn(world.theirDevice, world.someone.email, world.someone.password);
    await world.theirDevice.getByRole("button", { name: "Allow" }).click();
    await expect(world.theirDevice).toHaveURL(`${APP_URL}/me`);
  },
);

When("I open their page", async ({ page, world }) => {
  const person = someoneOf(world);
  await page.goto(`/admin/users?q=${encodeURIComponent(person.email)}`);
  await page.getByRole("link", { name: person.name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: person.name })).toBeVisible();
});

When("they sign in with a wrong password", async ({ world, newDevice }) => {
  const person = someoneOf(world);
  const device = await newDevice();
  await submitSignIn(device, person.email, `${person.password}-wrong`);
  await expect(device.getByRole("alert")).toBeVisible();
});

When("I open the activity page", async ({ page }) => {
  await page.goto("/admin/activity");
});

Then("the example app is among the apps with access to their account", async ({ page }) => {
  const apps = page.getByRole("list", { name: "Apps with access" });
  await expect(apps.getByRole("listitem").filter({ hasText: EXAMPLE_APP })).toBeVisible();
});

Then("their recent activity shows, newest first:", async ({ page }, table: DataTable) => {
  await expectActivity(page, "Recent activity", table.raw().flat());
});

When("I open the example app's page from their recent activity", async ({ page }) => {
  await page
    .getByRole("table", { name: "Recent activity, newest first" })
    .getByRole("link", { name: EXAMPLE_APP, exact: true })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1, name: EXAMPLE_APP })).toBeVisible();
});

Then("they are among the people with access to it", async ({ page, world }) => {
  const people = page.getByRole("list", { name: "People with access" });
  await expect(
    people.getByRole("link", { name: someoneOf(world).name, exact: true }),
  ).toBeVisible();
});

When("I look for their activity on the activity page", async ({ page, world }) => {
  await showActivity(page, { email: someoneOf(world).email });
});

Then("the activity shows, newest first:", async ({ page }, table: DataTable) => {
  await expectActivity(page, "Activity", table.raw().flat());
});

When("I remove the example app's access to their account", async ({ page }) => {
  const row = page
    .getByRole("list", { name: "Apps with access" })
    .getByRole("listitem")
    .filter({ hasText: EXAMPLE_APP });
  const dialog = page.getByRole("alertdialog");
  await openDialog(row.getByRole("button", { name: "Remove access" }), dialog);
  await dialog.getByRole("button", { name: "Remove access" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
});

Then(
  "they are told by email that an app's access to their account was removed",
  async ({ world, mailbox }) => {
    await mailbox.next(someoneOf(world).email, "An app's access to your account was removed");
  },
);

When("they sign in to the example app again", async ({ world }) => {
  const device = theirDeviceOf(world);
  await device.getByRole("button", { name: "Sign out of this app" }).click();
  await expect(device).toHaveURL(`${APP_URL}/`);
  await startExampleSignIn(device);
});

Then("the example app asks them to allow it again", async ({ world }) => {
  const device = theirDeviceOf(world);
  // Still signed in here: straight to the consent screen, which asks as it did the first time.
  await expect(device).toHaveURL(new RegExp(`^${AUTH_URL}/consent`));
  await expect(device.getByRole("button", { name: "Allow" })).toBeVisible();
});

Then(
  "the activity page shows the service was refused a token with {string}",
  async ({ page, world }, code: string) => {
    if (!world.service) throw new Error("No service yet.");
    await showActivity(page, { app: world.service.clientId, outcome: "Refused" });
    await expectActivity(page, "Activity", ["Token refused"]);
    const row = page.getByRole("table", { name: "Activity, newest first" }).locator("tbody tr");
    await expect(row.first()).toContainText(code);
    await expect(row.first()).toContainText(world.service.api);
  },
);

Then("the failed sign-in was refused with {string}", async ({ page }, code: string) => {
  const row = page
    .getByRole("table", { name: "Recent activity, newest first" })
    .locator("tbody tr")
    .first();
  await expect(row).toContainText(code);
  await expect(row).toContainText("At the password");
});

When("I export what the activity page shows", async ({ page, world }) => {
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export to Excel" }).click();
  world.download = await download;
});

Then("a spreadsheet is downloaded", async ({ world }) => {
  const downloaded = world.download;
  if (!downloaded) throw new Error("Nothing was downloaded.");
  expect(downloaded.suggestedFilename()).toMatch(/^activity-\d{4}-\d{2}-\d{2}\.xlsx$/);
  // An .xlsx is a zip: it starts with the zip signature.
  const file = await readFile(await downloaded.path());
  expect(file.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
});
