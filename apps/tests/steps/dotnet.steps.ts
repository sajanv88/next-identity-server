import { expect, type Page } from "@playwright/test";
import { AUTH_URL, DOTNET_READY, DOTNET_URL } from "../support/env";
import { createAccount } from "../support/people";
import { submitSignIn } from "../support/ui";
import { Given, me, Then, When } from "./fixtures";

async function expectDotnetAppSignedIn(page: Page, email: string): Promise<void> {
  await expect(page).toHaveURL(`${DOTNET_URL}/me`);
  await expect(page.getByRole("heading", { name: "Who you are" })).toBeVisible();
  await expect(page.getByText(`Signed in as ${email} (verified)`)).toBeVisible();
}

Given("the example .NET app is set up", async ({ $test }) => {
  // It needs its own client, which `pnpm db:seed` makes, and the .NET SDK to run it.
  $test.skip(!DOTNET_READY, "Set up apps/example-dotnet first: see its README (pnpm db:seed).");
});

Given("I have signed in to the .NET app", async ({ page, world, mailbox }) => {
  world.person = await createAccount(mailbox);
  await page.goto(`${DOTNET_URL}/me`);
  await submitSignIn(page, world.person.email, world.person.password);
  await page.getByRole("button", { name: "Allow" }).click();
  await expectDotnetAppSignedIn(page, world.person.email);
});

When("I open a page of the .NET app that needs me signed in", async ({ page }) => {
  await page.goto(`${DOTNET_URL}/me`);
  // Sent to sign in: the app's /auth/login, then the auth server's.
  await expect(page).toHaveURL(new RegExp(`^${AUTH_URL}/login\\?`));
});

When("I sign out of the .NET app and of the auth server", async ({ page }) => {
  await page.getByRole("button", { name: "Sign out of the auth server too" }).click();
});

Then("the .NET app shows who I am", async ({ page, world }) => {
  await expectDotnetAppSignedIn(page, me(world).email);
});

Then("I am back on the .NET app, signed out", async ({ page }) => {
  await expect(page).toHaveURL(`${DOTNET_URL}/`);
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});
