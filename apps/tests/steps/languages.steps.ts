import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { APP_URL, AUTH_URL } from "../support/env";
import { Then, When, type World } from "./fixtures";

// The words to expect come from the auth server's own dictionaries, so a corrected translation
// doesn't break the scenario.
type Words = { login: { title: string }; common: { language: { label: string } } };
const words = (code: string): Words =>
  JSON.parse(
    readFileSync(
      new URL(`../../auth-server/src/shared/i18n/dictionaries/${code}.json`, import.meta.url),
      "utf8",
    ),
  );
const LANGUAGES = { English: "en", Dutch: "nl", Tamil: "ta" } as const;

function visitor(world: World): Page {
  if (!world.otherDevice) throw new Error("No visitor yet: one opens the sign-in page first.");
  return world.otherDevice;
}

async function saveLanguages(page: Page, on: readonly string[], defaultCode: string) {
  await page.goto("/admin/languages");
  for (const [name, code] of [
    ["English", "en"],
    ["Nederlands", "nl"],
    ["தமிழ்", "ta"],
  ] as const) {
    const control = page.getByRole("switch", { name, exact: true });
    if ((await control.getAttribute("aria-checked")) !== String(on.includes(code))) {
      await control.click();
    }
  }
  await page.getByLabel("Default language").selectOption(defaultCode);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // The whole text: a part of it also matches the toast's live region for screen readers.
  await expect(
    page.getByText("Languages saved. This server uses them now; other servers within 30 seconds.", {
      exact: true,
    }),
  ).toBeVisible();
}

When("I turn on Dutch and Tamil on the Languages screen", async ({ page }) => {
  await saveLanguages(page, ["en", "nl", "ta"], "en");
});

When("I turn every language but English off", async ({ page }) => {
  await saveLanguages(page, ["en"], "en");
});

Then(
  "a visitor whose app asks for Dutch sees the sign-in page in {word}",
  async ({ world, newDevice }, language: keyof typeof LANGUAGES) => {
    const code = LANGUAGES[language];
    world.otherDevice = await newDevice();
    const page = world.otherDevice;
    // What an app's authorization request carries to the login page.
    await page.goto("/login?ui_locales=nl");
    await expect(page.locator("html")).toHaveAttribute("lang", code);
    await expect(
      page.getByRole("heading", { level: 1, name: words(code).login.title }),
    ).toBeVisible();
  },
);

Then(
  "signing in to the example app in Dutch shows the sign-in page in Dutch",
  async ({ newDevice }) => {
    // nextidp pushes ui_locales with the rest (PAR), and the auth server keeps it to /login.
    const page = await newDevice();
    await page.goto(APP_URL);
    await page.getByRole("link", { name: "Sign in in Dutch" }).click();
    await expect(page).toHaveURL(new RegExp(`^${AUTH_URL}/login`));
    await expect(page.locator("html")).toHaveAttribute("lang", "nl");
    await expect(
      page.getByRole("heading", { level: 1, name: words("nl").login.title }),
    ).toBeVisible();
  },
);

When("they choose Tamil in the language menu", async ({ world }) => {
  const page = visitor(world);
  const label = words((await page.locator("html").getAttribute("lang")) ?? "en").common.language
    .label;
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("menuitemradio", { name: "தமிழ்" }).click();
});

Then("they see the sign-in page in Tamil", async ({ world }) => {
  const page = visitor(world);
  await expect(page.locator("html")).toHaveAttribute("lang", "ta");
  await expect(
    page.getByRole("heading", { level: 1, name: words("ta").login.title }),
  ).toBeVisible();
});
