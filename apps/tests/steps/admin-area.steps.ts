import { randomBytes } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import type { DataTable } from "playwright-bdd";
import { AUTH_URL } from "../support/env";
import { field, openDialog } from "../support/ui";
import { Then, When, type World } from "./fixtures";

// The admin area (/admin): the overview's cards, the sidebar, and the trusted origins screen.

function originOf(world: World): string {
  if (!world.origin)
    throw new Error('No origin added yet: start with "When I add a trusted origin".');
  return world.origin;
}

/** The origins table's row for one origin, found by its row header. */
function originRow(page: Page, origin: string): Locator {
  return page
    .getByRole("table", { name: "Trusted origins" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: origin }) });
}

/** Opens the add-origin dialog and submits `origin` with `label`. */
async function submitOrigin(page: Page, origin: string, label: string): Promise<Locator> {
  await page.goto("/admin/origins");
  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "Add origin", exact: true }), dialog);
  await field(dialog, "Origin").fill(origin);
  await field(dialog, "Label").fill(label);
  await dialog.getByRole("button", { name: "Add origin", exact: true }).click();
  return dialog;
}

When("I open the admin area", async ({ page }) => {
  await page.goto("/admin");
});

Then("I see a card for each part:", async ({ page }, table: DataTable) => {
  await expect(page.getByRole("heading", { level: 1, name: "Admin" })).toBeVisible();
  for (const title of table.raw().flat()) {
    await expect(page.getByRole("heading", { level: 2, name: title, exact: true })).toBeVisible();
  }
});

When("I open {string} in the admin sidebar", async ({ page }, name: string) => {
  await page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name }).click();
});

Then("I am on the trusted origins screen", async ({ page }) => {
  await expect(page).toHaveURL(`${AUTH_URL}/admin/origins`);
  await expect(page.getByRole("heading", { level: 1, name: "Trusted origins" })).toBeVisible();
  const link = page
    .getByRole("navigation", { name: "Admin" })
    .getByRole("link", { name: "Trusted origins" });
  await expect(link).toHaveAttribute("aria-current", "page");
});

When("I add a trusted origin", async ({ page, world }) => {
  // Its own host each run: the database outlives a run, and origins are unique.
  world.origin = `https://e2e-${randomBytes(4).toString("hex")}.example.com`;
  const dialog = await submitOrigin(page, world.origin.toUpperCase(), "E2E app");
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`${world.origin} is trusted now.`, { exact: true })).toBeVisible();
});

Then("the origin is listed as one an admin added", async ({ page, world }) => {
  const row = originRow(page, originOf(world));
  await expect(row).toBeVisible();
  await expect(row.getByText("E2E app", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: `Remove ${originOf(world)}` })).toBeEnabled();
});

Then("the deployment's origins can't be removed", async ({ page }) => {
  const locked = page.getByRole("row").filter({ hasText: "From the deployment" });
  for (const row of await locked.all()) {
    await expect(row.getByRole("button", { name: /^Remove / })).toBeDisabled();
  }
});

When("I remove the origin", async ({ page, world }) => {
  const origin = originOf(world);
  const dialog = page.getByRole("alertdialog");
  await openDialog(
    originRow(page, origin).getByRole("button", { name: `Remove ${origin}` }),
    dialog,
  );
  await dialog.getByRole("button", { name: "Remove origin", exact: true }).click();
  await expect(dialog).toBeHidden();
});

Then("the origin is no longer trusted", async ({ page, world }) => {
  await expect(originRow(page, originOf(world))).toHaveCount(0);
  await page.reload();
  await expect(originRow(page, originOf(world))).toHaveCount(0);
});

When("I try to add the origin {string}", async ({ page }, origin: string) => {
  await submitOrigin(page, origin, "");
});

Then("I am told to enter an origin", async ({ page }) => {
  await expect(page.getByRole("dialog").getByText(/^Enter an origin/)).toBeVisible();
});
