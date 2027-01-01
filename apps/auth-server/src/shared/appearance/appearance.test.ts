import { describe, expect, it } from "vitest";
import {
  appearanceOf,
  DEFAULT_APPEARANCE,
  htmlAttributes,
  parseAppearance,
  serializeAppearance,
} from "./appearance";

describe("the appearance cookie", () => {
  it("is Ledger until someone chooses", () => {
    expect(parseAppearance(undefined)).toEqual({ mode: "system", preset: "ledger" });
    expect(htmlAttributes(DEFAULT_APPEARANCE)).toEqual({
      "data-theme": "system",
      "data-preset": "ledger",
    });
  });

  it("keeps a choice saved now, nuvui's own default included", () => {
    for (const appearance of [
      { mode: "dark", preset: "default" },
      { mode: "light", preset: "ink" },
    ] as const) {
      expect(parseAppearance(serializeAppearance(appearance))).toEqual(appearance);
    }
    expect(htmlAttributes({ mode: "dark", preset: "default" })).toEqual({ "data-theme": "dark" });
  });

  it("reads a saved default from before as not chosen, and keeps its mode", () => {
    expect(parseAppearance("dark.default")).toEqual({ mode: "dark", preset: "ledger" });
    expect(parseAppearance("light.meadow")).toEqual({ mode: "light", preset: "meadow" });
  });

  it("is the default for anything else", () => {
    for (const value of ["", "dark", "dark.purple", "dark.ink.3", "dark.ink.2.x", "bright.ink.2"]) {
      expect(parseAppearance(value)).toEqual(DEFAULT_APPEARANCE);
    }
    expect(appearanceOf("dark", "nope")).toEqual(DEFAULT_APPEARANCE);
  });
});
