import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "@/shared/i18n/dictionaries/en.json";
import type { ReturnDestination, SelfRegistration } from "../../types";
import { ReturnNotice } from "./return-notice";

/** What a sighted reader sees, as plain text. */
function seen(returnTo: ReturnDestination | undefined, selfRegistered?: SelfRegistration) {
  return renderToStaticMarkup(
    createElement(ReturnNotice, { returnTo, selfRegistered, t: en.consent.returnNotice }),
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .replace(/ ([.,:])/g, "$1")
    .trim();
}

const registered: SelfRegistration = { kind: "registration" };

describe("ReturnNotice", () => {
  it("names where an app the admins added sends you back, with no warning", () => {
    expect(seen({ kind: "site", host: "app.example.com" })).toBe(
      "Then you go back to app.example.com.",
    );
  });

  it("warns once about an app that registered itself", () => {
    expect(seen({ kind: "app", scheme: "editor" }, registered)).toBe(
      "Your administrators haven't added this app It registered itself here, so its name is only what it calls itself. Allow it only if you started this from an app you trust. Then you go back to the app that opens editor: links.",
    );
  });

  it("gives an app on this device one closing sentence of its own, not two", () => {
    const text = seen({ kind: "this-device", host: "127.0.0.1:33418" }, registered);
    expect(text).toBe(
      "Your administrators haven't added this app It registered itself here, so its name is only what it calls itself. It runs on this device: allow it only if you've just started it yourself, from an app you trust. Then you go back to an app on this device, at 127.0.0.1:33418.",
    );
    expect(text.match(/allow it only if/gi)).toHaveLength(1);
  });

  it("says when a discovered app sends you to another site", () => {
    expect(
      seen(
        { kind: "site", host: "elsewhere.example" },
        { kind: "document", host: "agent.example" },
      ),
    ).toBe(
      "Your administrators haven't added this app It says it's from agent.example. It sends you back to another site, elsewhere.example. Allow it only if you started this from an app you trust. Then you go back to elsewhere.example.",
    );
  });
});
