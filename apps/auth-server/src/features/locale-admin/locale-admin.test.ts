import { describe, expect, it, vi } from "vitest";
import { createHarness } from "@/shared/auth/test-harness";
import { createLocaleSettings } from "@/shared/i18n/locale-settings";
import { parseForm } from "@/shared/validation/field-errors";
import { LanguagesSchema } from "./schemas/languages";
import { languagesView, saveLanguages } from "./server/languages";

const DEPLOYMENT = { enabled: ["en" as const], defaultLocale: "en" as const };

describe("the Languages form", () => {
  it("takes shipped languages only, at least one, with the default among them", () => {
    expect(parseForm(LanguagesSchema, { enabled: ["en", "ta"], defaultLocale: "ta" })).toEqual({
      ok: true,
      value: { enabled: ["en", "ta"], defaultLocale: "ta" },
    });
    expect(parseForm(LanguagesSchema, { enabled: [], defaultLocale: "en" })).toEqual({
      ok: false,
      errors: { enabled: "Turn on at least one language." },
    });
    expect(parseForm(LanguagesSchema, { enabled: ["en"], defaultLocale: "nl" })).toEqual({
      ok: false,
      errors: { defaultLocale: "The default language has to be on." },
    });
    expect(parseForm(LanguagesSchema, { enabled: ["en", "fr"], defaultLocale: "en" }).ok).toBe(
      false,
    );
  });
});

describe("saving the languages", () => {
  it("shows the deployment's until saved, then what was saved, and clears the cache", async () => {
    const h = await createHarness();
    const [admin] = (
      await h.sql(
        "insert into users (name, email, role) values ('Ada', 'ada@example.com', 'admin') returning id",
      )
    ).rows as { id: string }[];
    if (!admin) throw new Error("no admin");

    const before = await languagesView(h.database, DEPLOYMENT);
    expect(before.fromDeployment).toBe(true);
    expect(before.rows.map((row) => [row.code, row.enabled, row.isDefault])).toEqual([
      ["en", true, true],
      ["nl", false, false],
      ["ta", false, false],
    ]);

    const cache = createLocaleSettings(async () => undefined, DEPLOYMENT);
    const clear = vi.spyOn(cache, "clear");
    await saveLanguages({ db: h.database, cache }, admin.id, {
      enabled: ["ta", "en"],
      defaultLocale: "ta",
    });
    expect(clear).toHaveBeenCalledOnce();

    const after = await languagesView(h.database, DEPLOYMENT);
    expect(after.fromDeployment).toBe(false);
    expect(after.rows.map((row) => [row.code, row.enabled, row.isDefault])).toEqual([
      ["en", true, false],
      ["nl", false, false],
      ["ta", true, true],
    ]);
    // Stored in the shipped order.
    const { rows } = await h.sql("select enabled, default_locale from locale_settings");
    expect(rows).toEqual([{ enabled: ["en", "ta"], default_locale: "ta" }]);
  });
});
