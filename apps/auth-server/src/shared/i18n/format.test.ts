import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { format, plural } from "./format";
import { usableLocaleSettings } from "./locales";
import { rich } from "./rich";

describe("filling in messages", () => {
  it("replaces placeholders and leaves unknown ones", () => {
    expect(format("Use {appName}, {who}.", { appName: "Acme" })).toBe("Use Acme, {who}.");
    expect(format("{n}{n}", { n: 1 })).toBe("11");
    expect(format("{constructor}", {})).toBe("{constructor}");
  });

  it("picks the plural form for the language", () => {
    const minutes = { one: "1 minute", other: "{count} minutes" };
    expect(plural("en", 1, minutes)).toBe("1 minute");
    expect(plural("en", 15, minutes)).toBe("15 minutes");
    expect(plural("nl", 5, { one: "1 minuut", other: "{count} minuten" })).toBe("5 minuten");
    expect(plural("ta", 1, { one: "1 நிமிடம்", other: "{count} நிமிடங்கள்" })).toBe("1 நிமிடம்");
  });

  it("puts elements where the translation places them, and escapes the rest", () => {
    const link = createElement("a", { href: "/x" }, "Go");
    const html = renderToStaticMarkup(
      createElement("p", null, rich("{link} <b>now</b> {missing}", { link })),
    );
    expect(html).toBe('<p><a href="/x">Go</a> &lt;b&gt;now&lt;/b&gt; {missing}</p>');
  });
});

describe("the language settings", () => {
  const deployment = { enabled: ["en"] as const, defaultLocale: "en" as const };

  it("keeps what's shipped, in the shipped order", () => {
    expect(
      usableLocaleSettings({ enabled: ["ta", "xx", "en"], defaultLocale: "ta" }, deployment),
    ).toEqual({
      enabled: ["en", "ta"],
      defaultLocale: "ta",
    });
  });

  it("falls back to the deployment's without a usable default", () => {
    expect(usableLocaleSettings(undefined, deployment)).toBe(deployment);
    expect(usableLocaleSettings({ enabled: ["nl"], defaultLocale: "ta" }, deployment)).toBe(
      deployment,
    );
    expect(usableLocaleSettings({ enabled: ["xx"], defaultLocale: "xx" }, deployment)).toBe(
      deployment,
    );
  });
});
