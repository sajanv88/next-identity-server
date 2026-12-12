import { describe, expect, it } from "vitest";
import type { LocaleSettings } from "./locales";
import {
  acceptedLanguages,
  accountLocale,
  bestLocale,
  emailLocale,
  pickLocale,
  requestedLocale,
  uiLocalesOf,
} from "./negotiate";

const ALL: LocaleSettings = { enabled: ["en", "nl", "ta"], defaultLocale: "en" };
const NO_TAMIL: LocaleSettings = { enabled: ["en", "nl"], defaultLocale: "nl" };

const request = (headers: Record<string, string>) => ({ headers: new Headers(headers) });

describe("which language a page is in", () => {
  it("takes the menu's choice first, then the app's, the account's, the browser's, the default", () => {
    const all = { cookie: "ta", uiLocales: "nl", account: "en", acceptLanguage: "nl" };
    expect(pickLocale(all, ALL)).toBe("ta");
    expect(pickLocale({ ...all, cookie: null }, ALL)).toBe("nl");
    expect(pickLocale({ account: "ta", acceptLanguage: "nl" }, ALL)).toBe("ta");
    expect(pickLocale({ acceptLanguage: "ta-IN,en;q=0.5" }, ALL)).toBe("ta");
    expect(pickLocale({}, ALL)).toBe("en");
  });

  it("skips a language that's off, at every step", () => {
    expect(pickLocale({ cookie: "ta", uiLocales: "ta", account: "ta" }, NO_TAMIL)).toBe("nl");
    expect(pickLocale({ acceptLanguage: "ta, en;q=0.9" }, NO_TAMIL)).toBe("en");
  });

  it("matches regions to the language, in order of preference", () => {
    expect(bestLocale(["nl-BE"], ["en", "nl"])).toBe("nl");
    expect(bestLocale(["fr-FR", "nl-NL", "en"], ["en", "nl"])).toBe("nl");
    expect(bestLocale(["fr"], ["en", "nl"])).toBeUndefined();
    expect(acceptedLanguages("nl-NL,nl;q=0.9,en;q=0.8,fr;q=0")).toEqual(["nl-NL", "nl", "en"]);
  });

  it("ignores what isn't a language tag, and input that's far too long", () => {
    expect(bestLocale(["xx-!!", "<script>", "*"], ["en", "nl"])).toBeUndefined();
    expect(pickLocale({ uiLocales: "!!! nl" }, ALL)).toBe("nl");
    expect(pickLocale({ acceptLanguage: `nl,${"x".repeat(2000)}` }, ALL)).toBe("en");
    expect(pickLocale({ cookie: "constructor" }, ALL)).toBe("en");
  });

  it("reads ui_locales from the page's address", () => {
    expect(uiLocalesOf("/login?client_id=app&ui_locales=ta%20en&sig=x")).toBe("ta en");
    expect(uiLocalesOf("/login")).toBeNull();
    expect(uiLocalesOf(null)).toBeNull();
  });
});

describe("which language an email is in", () => {
  it("is the account's, else the page's, the menu's, the browser's, the default", () => {
    expect(emailLocale("ta", request({ "x-locale": "nl" }), ALL)).toBe("ta");
    expect(emailLocale(null, request({ "x-locale": "nl" }), ALL)).toBe("nl");
    expect(emailLocale(null, request({ cookie: "a=1; locale=ta" }), ALL)).toBe("ta");
    expect(emailLocale(null, request({ "accept-language": "nl" }), ALL)).toBe("nl");
    expect(emailLocale(null, undefined, ALL)).toBe("en");
  });

  it("never uses a language that's off", () => {
    expect(emailLocale("ta", undefined, NO_TAMIL)).toBe("nl");
    expect(accountLocale("ta", NO_TAMIL)).toBe("nl");
    expect(accountLocale("nl", NO_TAMIL)).toBe("nl");
    expect(accountLocale(null, NO_TAMIL)).toBe("nl");
  });

  it("gives a new account the language its request asks for, of those shipped", () => {
    expect(requestedLocale(request({ "x-locale": "ta" }))).toBe("ta");
    expect(requestedLocale(request({ cookie: "locale=nl" }))).toBe("nl");
    expect(requestedLocale(request({ "accept-language": "ta-IN" }))).toBe("ta");
    expect(requestedLocale(request({ "accept-language": "fr" }))).toBeNull();
    expect(requestedLocale(undefined)).toBeNull();
  });
});
