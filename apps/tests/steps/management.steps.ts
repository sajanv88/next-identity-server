import { type APIRequestContext, expect, type Page, request } from "@playwright/test";
import { AUTH_URL, MANAGEMENT_READY } from "../support/env";
import { type Person, randomIp } from "../support/people";
import { expectSignedIn, field, openDialog } from "../support/ui";
import { Given, Then, When, type World } from "./fixtures";

// A service's part, as a product's operator console plays it: its own token (client
// credentials) for the management API, a request filed, and its status read back. The admin's
// part is the browser, on /admin/requests. `pnpm db:seed` makes the service's client when
// MANAGEMENT_API=true.

const MANAGEMENT = `${AUTH_URL}/api/auth/management`;
/** What the deciding admin writes on a denial, for the service to read back. */
const NOTE = "E2E: ask the account's owner first";

type Management = NonNullable<World["management"]>;

function someoneOf(world: World): Person {
  if (!world.someone) throw new Error("No one to manage yet: start with a Given about someone.");
  return world.someone;
}

function managementOf(world: World): Management {
  if (!world.management?.requestId) throw new Error("The service hasn't asked for anything yet.");
  return world.management;
}

async function client(): Promise<APIRequestContext> {
  return request.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
}

/** The service's own token for the management API, both scopes. */
async function serviceToken(): Promise<string> {
  const id = process.env.EXAMPLE_MANAGEMENT_CLIENT_ID ?? "";
  const secret = process.env.EXAMPLE_MANAGEMENT_CLIENT_SECRET ?? "";
  const api = await client();
  try {
    const response = await api.post(`${AUTH_URL}/api/auth/oauth2/token`, {
      headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
      form: {
        grant_type: "client_credentials",
        resource: MANAGEMENT,
        scope: "management:users.read management:users.manage",
      },
    });
    expect(response.status()).toBe(200);
    return ((await response.json()) as { access_token: string }).access_token;
  } finally {
    await api.dispose();
  }
}

/** A call to the management API with the service's token. */
async function callManagement(
  world: World,
  method: "GET" | "POST",
  path: string,
  data?: Record<string, unknown>,
) {
  world.management ??= { token: await serviceToken() };
  const api = await client();
  try {
    const response = await api.fetch(`${MANAGEMENT}${path}`, {
      method,
      headers: { authorization: `Bearer ${world.management.token}` },
      ...(data ? { data } : {}),
    });
    return {
      status: response.status(),
      body: (await response.json()) as Record<string, unknown> & {
        request?: { id: string; status: string; note: string | null };
        error?: string;
      },
    };
  } finally {
    await api.dispose();
  }
}

/** The account's id, as the service finds it: a lookup by email, answered at once. */
async function idOf(world: World, person: Person): Promise<string> {
  const answer = await callManagement(
    world,
    "GET",
    `/users?email=${encodeURIComponent(person.email)}`,
  );
  expect(answer.status).toBe(200);
  const user = answer.body.user as { id: string; email: string };
  expect(user.email).toBe(person.email);
  return user.id;
}

/** Files a request about them; it must be waiting for an admin, not done. */
async function ask(world: World, path: string, data: Record<string, unknown> = {}): Promise<void> {
  const userId = await idOf(world, someoneOf(world));
  const answer = await callManagement(world, "POST", path, { userId, ...data });
  expect(answer.status).toBe(202);
  expect(answer.body.request?.status).toBe("pending");
  world.management = { token: world.management?.token ?? "", requestId: answer.body.request?.id };
}

/** A toast's words. Exact: the toast's live region repeats them as "Notification …". */
async function expectToast(page: Page, text: string): Promise<void> {
  await expect(page.getByText(text, { exact: true })).toBeVisible();
}

Given("the management API is set up", async ({ $test }) => {
  $test.skip(
    !MANAGEMENT_READY,
    "Set MANAGEMENT_API=true, run pnpm db:seed, and put the EXAMPLE_MANAGEMENT_CLIENT_* it prints in .env.",
  );
});

When("a service asks to disable their account", async ({ world }) => {
  await ask(world, "/users/disable", { reason: "E2E: chargeback" });
});

When("a service asks to sign them out everywhere", async ({ world }) => {
  await ask(world, "/users/sign-out");
});

Then("their admin page says a service's request is waiting", async ({ page, world }) => {
  const person = someoneOf(world);
  await page.goto(`/admin/users?q=${encodeURIComponent(person.email)}`);
  await page.getByRole("link", { name: person.name, exact: true }).click();
  await expect(page.getByText("A service asked to change this account")).toBeVisible();
  await page.getByRole("link", { name: "Review requests" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Requests" })).toBeVisible();
});

When("I approve the service's request", async ({ page, world }) => {
  const person = someoneOf(world);
  await page.goto("/admin/requests");
  const dialog = page.getByRole("dialog");
  await openDialog(
    page.getByRole("button", { name: `Approve: Disable ${person.name}`, exact: false }),
    dialog,
  );
  await dialog.getByRole("button", { name: "Approve and disable" }).click();
  await expectToast(page, "Approved and done");
  await page.goto("/admin/requests?view=decided");
  await expect(page.getByText(`Disable ${person.name}`, { exact: false }).first()).toBeVisible();
});

When("I deny the service's request, noting why", async ({ page, world }) => {
  const person = someoneOf(world);
  await page.goto("/admin/requests");
  const dialog = page.getByRole("dialog");
  await openDialog(
    page.getByRole("button", { name: `Deny: Sign out ${person.name} everywhere` }),
    dialog,
  );
  await field(dialog, "Note").fill(NOTE);
  await dialog.getByRole("button", { name: "Deny request" }).click();
  await expectToast(page, "Request denied");
});

Then("their device is still signed in", async ({ world }) => {
  const device = world.theirDevice;
  if (!device) throw new Error("They haven't signed in on a device of their own.");
  await device.goto("/account/security");
  await expectSignedIn(device, someoneOf(world).email);
});

Then("the service is told its request was approved", async ({ world }) => {
  const { requestId } = managementOf(world);
  const answer = await callManagement(world, "GET", `/requests/${requestId}`);
  expect(answer.status).toBe(200);
  expect(answer.body.request?.status).toBe("approved");
});

Then("the service is told its request was denied, with my note", async ({ world }) => {
  const { requestId } = managementOf(world);
  const answer = await callManagement(world, "GET", `/requests/${requestId}`);
  expect(answer.body.request).toMatchObject({ status: "denied", note: NOTE });
});

Then("the service is refused when it asks to enable their account", async ({ world }) => {
  const userId = await idOf(world, someoneOf(world));
  const answer = await callManagement(world, "POST", "/users/enable", { userId });
  expect(answer.status).toBe(409);
  expect(answer.body.error).toBe("disabled_by_admin");
});
