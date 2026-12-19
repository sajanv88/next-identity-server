import { expect } from "@playwright/test";
import { APP_URL, AUTH_URL } from "../support/env";
import { field } from "../support/ui";
import { me, Then, When } from "./fixtures";

When("the example app invites me to sign up", async ({ page, world }) => {
  const query = new URLSearchParams({ prompt: "create", login_hint: me(world).email });
  await page.goto(`${APP_URL}/oidc/login?${query}`);
});

Then("I am on the sign-up page with my email filled in", async ({ page, world }) => {
  await expect(page).toHaveURL(new RegExp(`^${AUTH_URL}/signup\\?`));
  await expect(page.getByRole("heading", { name: "Create an account" })).toBeVisible();
  await expect(field(page, "Email")).toHaveValue(me(world).email);
});

When("I sign up there with my name and a password", async ({ page, world }) => {
  await field(page, "Name").fill(me(world).name);
  await field(page, "Password").fill(me(world).password);
  await page.getByRole("button", { name: "Create account" }).click();
});
