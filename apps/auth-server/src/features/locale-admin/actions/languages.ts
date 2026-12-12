"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import { requireAdmin } from "@/shared/auth/session";
import { getLocaleSettingsCache } from "@/shared/i18n/settings-cache";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { LanguagesSchema } from "../schemas/languages";
import { LANGUAGES_PATH, saveLanguages } from "../server/languages";
import type { LanguagesState } from "../types";

// No typed input, so no Turnstile, as on the other buttons-only admin forms.
export async function saveLanguagesAction(
  previous: LanguagesState,
  formData: FormData,
): Promise<LanguagesState> {
  const session = await requireAdmin(LANGUAGES_PATH);
  const attempt = previous.attempt + 1;
  const enabled = formData.getAll("enabled").filter((value) => typeof value === "string");
  const parsed = parseForm(LanguagesSchema, {
    enabled,
    defaultLocale: formData.get("defaultLocale") ?? "",
  });
  if (!parsed.ok) return { attempt, errors: parsed.errors, saved: false };
  await traceFlow("admin.locales.update", async () => {
    await saveLanguages({ db, cache: getLocaleSettingsCache() }, session.user.id, parsed.value);
    return { kind: "saved" as const };
  });
  refresh();
  return { attempt, errors: {}, saved: true };
}
