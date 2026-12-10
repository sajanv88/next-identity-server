import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { AUTH_URL } from "../support/env";
import { field, openDialog, openDialogFromMenu } from "../support/ui";
import { Given, Then, When, type World } from "./fixtures";

// The clients screen's APIs and scopes (/admin/clients): a service made there, and the tokens
// it gets from the token endpoint with client credentials.

type Service = NonNullable<World["service"]>;

function serviceOf(world: World): Service {
  if (!world.service) throw new Error('No service yet: start with "When I create a service".');
  return world.service;
}

function serviceRow(page: Page, service: Service): Locator {
  return page.getByRole("row").filter({ hasText: service.clientId });
}

/** A checkbox group of the client dialog: "APIs" or "API scopes". */
function group(dialog: Locator, name: "APIs" | "API scopes"): Locator {
  return dialog.getByRole("group", { name });
}

/** A client-credentials token request for the API, as a service makes it. */
async function tokenFor(service: Service): Promise<Response> {
  return fetch(`${AUTH_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${service.clientId}:${service.secret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      scope: service.scope,
      resource: service.api,
    }),
  });
}

Given("the server offers an API with a scope", async ({ page, $test }) => {
  await page.goto("/admin/clients");
  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "New client" }), dialog);
  const service = dialog.getByRole("radio", { name: /^Service/ });
  $test.skip(
    (await service.isDisabled()) || (await group(dialog, "APIs").count()) === 0,
    "Set OAUTH_RESOURCES and OAUTH_API_SCOPES for the auth server.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

When("I create a service for that API", async ({ page, world }) => {
  await page.goto("/admin/clients");
  const dialog = page.getByRole("dialog");
  await openDialog(page.getByRole("button", { name: "New client" }), dialog);
  const name = `E2E service ${randomUUID().slice(0, 8)}`;
  await field(dialog, "Name").fill(name);
  await dialog.getByRole("radio", { name: /^Service/ }).click();
  // The first API and scope the server offers; a checkbox's value is what the form sends.
  const api = group(dialog, "APIs").getByRole("checkbox").first();
  const scope = group(dialog, "API scopes").getByRole("checkbox").first();
  await api.click();
  await scope.click();
  const picked = {
    api: (await api.getAttribute("value")) ?? "",
    scope: (await scope.getAttribute("value")) ?? "",
  };
  await dialog.getByRole("button", { name: "Create client" }).click();
  await expect(dialog.getByRole("heading", { name: `${name} is ready` })).toBeVisible();
  const [clientId = "", secret = ""] = await dialog
    .getByRole("definition")
    .locator("code")
    .allTextContents();
  expect(secret).not.toBe("");
  world.service = { name, clientId, secret, ...picked };
  await dialog.getByRole("button", { name: "Done" }).click();
});

Then("the service is listed with the API", async ({ page, world }) => {
  const service = serviceOf(world);
  const row = serviceRow(page, service);
  await expect(row.getByText("Service", { exact: true })).toBeVisible();
  await expect(row.getByText(service.api, { exact: true })).toBeVisible();
});

Then("the service gets a token for the API", async ({ world }) => {
  const answer = await tokenFor(serviceOf(world));
  expect(answer.status).toBe(200);
  const { access_token } = (await answer.json()) as { access_token: string };
  const [, payload = ""] = access_token.split(".");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { aud: string };
  expect(claims.aud).toBe(serviceOf(world).api);
});

When("I take the API away from the service", async ({ page, world }) => {
  const service = serviceOf(world);
  const dialog = page.getByRole("dialog");
  await openDialogFromMenu(
    page,
    serviceRow(page, service).getByRole("button", { name: `Actions for ${service.name}` }),
    "Edit",
    dialog,
  );
  await group(dialog, "APIs").getByRole("checkbox", { name: service.api }).click();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  // Exact: the toast's live region repeats it as "Notification …".
  await expect(page.getByText(`${service.name} was saved`, { exact: true })).toBeVisible();
  await expect(serviceRow(page, service).getByText(service.api, { exact: true })).toHaveCount(0);
});

Then("the service gets no token for the API", async ({ world }) => {
  const answer = await tokenFor(serviceOf(world));
  expect(answer.status).toBe(400);
  expect(await answer.json()).toMatchObject({ error: "invalid_target" });
});
