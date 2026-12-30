import { expect, type Locator, type Page } from "@playwright/test";
import type { DataTable } from "playwright-bdd";
import { removeWebhooksAt } from "../support/database";
import { AUTH_URL, MCP_URL } from "../support/env";
import { openDialog } from "../support/ui";
import { Given, Then, When } from "./fixtures";

// Webhooks (22-webhooks.feature): an admin adds one for a service on /admin/webhooks, and the
// example MCP server receives it at /identity-events, checked by nextidp against the JWKS.

const WEBHOOKS = "/admin/webhooks";
const RECEIVER = `${MCP_URL}/identity-events`;

/** A toast's words. Exact: the toast's live region repeats them as "Notification …". */
async function expectToast(page: Page, text: string): Promise<void> {
  await expect(page.getByText(text, { exact: true })).toBeVisible();
}

function sendWebhooks(page: Page): Locator {
  return page.getByRole("switch", { name: "Send webhooks", exact: true });
}

function webhookRow(page: Page): Locator {
  return page
    .getByRole("table", { name: "Webhooks, newest first" })
    .locator("tbody tr")
    .filter({ hasText: RECEIVER });
}

/** Fills in Add webhook and sends it, returning the dialog. */
async function submitWebhook(page: Page, service: string, events: string[]): Promise<Locator> {
  await page.goto(WEBHOOKS);
  const dialog = page.getByRole("dialog", { name: "Add a webhook" });
  await openDialog(page.getByRole("button", { name: "Add webhook" }), dialog);
  await dialog.getByRole("combobox", { name: "Service" }).selectOption({ label: service });
  await dialog.getByRole("textbox", { name: "URL" }).fill(RECEIVER);
  for (const event of events) await dialog.getByRole("checkbox", { name: event }).check();
  await dialog.getByRole("button", { name: "Add webhook", exact: true }).click();
  return dialog;
}

Given("webhooks are on", async ({ page }) => {
  // What an earlier run left: the same address can't be added twice for a service.
  await removeWebhooksAt(RECEIVER);
  await page.goto(WEBHOOKS);
  await expect(page.getByRole("heading", { level: 1, name: "Webhooks" })).toBeVisible();
  const control = sendWebhooks(page);
  await expect(async () => {
    if (!(await control.isChecked())) await control.click();
    await expect(control).toBeChecked({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
});

When(
  "I add a webhook for the example MCP server for new accounts and removed access",
  async ({ page }) => {
    const dialog = await submitWebhook(page, "Example MCP server", [
      "user.created",
      "access.removed",
    ]);
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expectToast(page, "The webhook answered the verification event and was saved.");
    await expect(page.getByRole("heading", { level: 1, name: RECEIVER })).toBeVisible();
  },
);

Then("the webhook is listed for the example MCP server", async ({ page }) => {
  await page.goto(WEBHOOKS);
  const row = webhookRow(page);
  await expect(row).toContainText("Example MCP server");
  await expect(row).toContainText("2 events");
  await expect(row).toContainText("On");
});

When("I open the webhook's page", async ({ page }) => {
  await page.goto(WEBHOOKS);
  await webhookRow(page).getByRole("link", { name: RECEIVER }).click();
  await expect(page.getByRole("heading", { level: 1, name: RECEIVER })).toBeVisible();
});

Then("its deliveries show, delivered:", async ({ page }, table: DataTable) => {
  // Sent just after the event, so the page is loaded again until each one is there.
  const events = table.raw().map(([event]) => event ?? "");
  await expect(async () => {
    await page.reload();
    const rows = page.getByRole("table", { name: "Deliveries, newest first" }).locator("tbody tr");
    // Other scenarios sign people up meanwhile, so there can be more than one of each.
    for (const event of events) {
      const matching = rows.filter({ hasText: event });
      expect(await matching.count()).toBeGreaterThan(0);
      for (const row of await matching.all()) {
        await expect(row).toContainText("Delivered", { timeout: 2_000 });
      }
    }
  }).toPass({ timeout: 60_000 });
});

When("I delete the webhook", async ({ page }) => {
  const dialog = page.getByRole("alertdialog");
  await openDialog(page.getByRole("button", { name: "Delete", exact: true }), dialog);
  await dialog.getByRole("button", { name: "Delete webhook" }).click();
  await expect(page).toHaveURL(`${AUTH_URL}${WEBHOOKS}`);
});

Then("no webhook is listed", async ({ page }) => {
  await page.reload();
  await expect(webhookRow(page)).toHaveCount(0);
});

When("I turn webhooks off", async ({ page }) => {
  const control = sendWebhooks(page);
  await expect(control).toBeChecked();
  await control.click();
  await expectToast(page, "Webhooks are off. Nothing is sent.");
});

Then("I am told webhooks are off", async ({ page }) => {
  await page.reload();
  await expect(sendWebhooks(page)).not.toBeChecked();
  await expect(page.getByText("Webhooks are off", { exact: true })).toBeVisible();
});

When(
  "I add a webhook for the operator console at the example MCP server's address",
  async ({ page }) => {
    await removeWebhooksAt(RECEIVER);
    await submitWebhook(page, "Example operator console", ["user.created"]);
  },
);

Then("I am told the address answered 400, and the webhook wasn't saved", async ({ page }) => {
  // The token's audience is the operator console, so the example MCP server refuses it.
  const dialog = page.getByRole("dialog", { name: "Add a webhook" });
  await expect(dialog.getByText(/answered 400 to the verification event/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(dialog.getByText(/The webhook wasn't saved\./)).toBeVisible();
  await page.goto(WEBHOOKS);
  await expect(webhookRow(page)).toHaveCount(0);
});
