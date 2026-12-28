import { expect, type Page } from "@playwright/test";
import { ACCOUNT_PICKER_READY, AUTH_URL } from "../support/env";
import { createAccount, type Person } from "../support/people";
import { expectSignedIn, expectSignedOut, submitSignIn } from "../support/ui";
import { Given, me, Then, When, type World } from "./fixtures";

function other(world: World): Person {
  if (!world.someone) throw new Error("No second account yet.");
  return world.someone;
}

async function openAccountMenu(page: Page) {
  await page.getByRole("banner").getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
}

Given("the account picker is on", ({ $test }) => {
  $test.skip(
    !ACCOUNT_PICKER_READY,
    "Set ACCOUNT_PICKER=true for the auth server, as e2e.yaml does.",
  );
});

Given("I am signed in with two accounts in this browser", async ({ page, world, mailbox }) => {
  world.person = await createAccount(mailbox);
  world.someone = await createAccount(mailbox);
  await submitSignIn(page, world.person.email, world.person.password);
  await expectSignedIn(page, world.person.email);
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: "Add another account" }).click();
  await expect(page).toHaveURL(new RegExp(`^${AUTH_URL}/login\\?`));
  await submitSignIn(page, world.someone.email, world.someone.password);
  await expectSignedIn(page, world.someone.email);
});

Then("I am asked which account to continue with, and both are listed", async ({ page, world }) => {
  await expect(page).toHaveURL(new RegExp(`^${AUTH_URL}/select-account\\?`));
  await expect(page.getByRole("heading", { name: "Choose an account" })).toBeVisible();
  const accounts = page.getByRole("list", { name: "Accounts on this browser" });
  for (const person of [me(world), other(world)]) {
    await expect(accounts.getByText(person.email, { exact: true })).toBeVisible();
  }
});

When("I continue as my first account", async ({ page, world }) => {
  await page.getByRole("button", { name: `Continue as ${me(world).name}` }).click();
});

When("I remove my other account from this browser", async ({ page, world }) => {
  await page.getByRole("button", { name: `Remove ${other(world).name} from this browser` }).click();
});

When("I switch to my first account in the top bar", async ({ page, world }) => {
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: new RegExp(me(world).email) }).click();
});

When("I sign out of all accounts", async ({ page }) => {
  await page.getByRole("banner").getByRole("button", { name: "Sign out of all accounts" }).click();
});

Then("neither account is signed in here", async ({ page }) => {
  await expectSignedOut(page);
  await page.goto(`${AUTH_URL}/account/security`);
  await expectSignedOut(page);
});
