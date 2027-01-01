import * as v from "valibot";

// Light or dark (data-theme) and one of nuvui's presets (data-preset), chosen in the
// Appearance menu and kept in a cookie, so the server renders <html> with them already set.

export const MODES = [{ value: "system" }, { value: "light" }, { value: "dark" }] as const;

export const PRESETS = [
  { value: "default" },
  { value: "ink" },
  { value: "ledger" },
  { value: "meadow" },
  { value: "ember" },
  { value: "high-contrast" },
] as const;

export type Mode = (typeof MODES)[number]["value"];
export type Preset = (typeof PRESETS)[number]["value"];
export type Appearance = { mode: Mode; preset: Preset };

// Ledger until someone chooses. "default" is nuvui's own preset, still offered in the menu.
export const DEFAULT_APPEARANCE: Appearance = { mode: "system", preset: "ledger" };

export const APPEARANCE_COOKIE = "appearance";

const AppearanceSchema = v.object({
  mode: v.picklist(MODES.map((mode) => mode.value)),
  preset: v.picklist(PRESETS.map((preset) => preset.value)),
});

// Saved since Ledger became the default. Before, the menu saved "default" with every change of
// mode, so an unversioned "default" was never chosen and reads as the default (Ledger) now.
const VERSION = "2";

/** A mode and preset, or the default for anything else. */
export function appearanceOf(mode: unknown, preset: unknown): Appearance {
  const parsed = v.safeParse(AppearanceSchema, { mode, preset });
  return parsed.success ? parsed.output : DEFAULT_APPEARANCE;
}

/** The cookie's value ("dark.ink.2"), or the default for anything else: it's browser input. */
export function parseAppearance(value: string | undefined): Appearance {
  const [mode, preset, version, ...rest] = (value ?? "").split(".");
  if (rest.length > 0 || (version !== undefined && version !== VERSION)) return DEFAULT_APPEARANCE;
  const unchosen = version === undefined && preset === "default";
  return appearanceOf(mode, unchosen ? DEFAULT_APPEARANCE.preset : preset);
}

export function serializeAppearance({ mode, preset }: Appearance): string {
  return `${mode}.${preset}.${VERSION}`;
}

/** The attributes on <html>. The default preset is no attribute at all. */
export function htmlAttributes({ mode, preset }: Appearance) {
  return { "data-theme": mode, ...(preset === "default" ? {} : { "data-preset": preset }) };
}
