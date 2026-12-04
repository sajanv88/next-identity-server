import { describe, expect, it } from "vitest";
import { createConsoleProvider } from "./console-provider";
import { smtpTransportOptions } from "./smtp-provider";
import {
  accountDeletedTemplate,
  accountDisabledTemplate,
  accountEnabledTemplate,
  existingAccountTemplate,
  magicLinkTemplate,
  managementRequestTemplate,
  resetPasswordTemplate,
  twoFactorResetTemplate,
  verifyEmailTemplate,
} from "./templates";

const url = "https://auth.example.com/api/auth/verify?token=abc&callbackURL=%2F";

describe("account notices from admins", () => {
  it("says when a disabled account opens again, or that an admin has to enable it", async () => {
    const until = await accountDisabledTemplate({
      appName: "Sajan's Org",
      until: "1 December 2026",
    });
    expect(until.subject).toBe("Your account has been disabled · Sajan's Org");
    expect(until.text).toContain("You can sign in again from 1 December 2026.");
    const forever = await accountDisabledTemplate({ appName: "Sajan's Org" });
    expect(forever.text).toContain("until an administrator enables it again");
  });

  it("links an enabled account to sign-in", async () => {
    const email = await accountEnabledTemplate({
      appName: "Sajan's Org",
      loginUrl: "https://auth.example.com/login",
    });
    expect(email.subject).toBe("Your account is enabled again · Sajan's Org");
    expect(email.text.split(/\s+/)).toContain("https://auth.example.com/login");
  });

  it("warns of a two-factor reset, and says whether it's required again", async () => {
    const settingsUrl = "https://auth.example.com/account/security/two-factor";
    const required = await twoFactorResetTemplate({
      appName: "Sajan's Org",
      settingsUrl,
      required: true,
    });
    expect(required.subject).toBe("Two-factor authentication was turned off · Sajan's Org");
    expect(required.text).toContain("the next time you sign in");
    expect(required.text).toContain("tell your administrator now");
    expect(required.text.split(/\s+/)).toContain(settingsUrl);
    const optional = await twoFactorResetTemplate({
      appName: "Sajan's Org",
      settingsUrl,
      required: false,
    });
    expect(optional.text).toContain("Set it up again to keep your account safe.");
  });

  it("says a deleted account can't be brought back", async () => {
    const email = await accountDeletedTemplate({ appName: "Sajan's Org" });
    expect(email.subject).toBe("Your account has been deleted · Sajan's Org");
    expect(email.text).toContain("can't be brought back");
  });
});

describe("a service's request, to the admins", () => {
  const base = {
    appName: "Sajan's Org",
    service: "Billing console",
    asked: "disable Alan Turing (alan@example.com) until 3 January 2027, 00:00 UTC",
    expires: "11 December 2026",
    requestsUrl: "https://auth.example.com/admin/requests",
  };

  it("says what was asked, why, how many wait, and links to the requests screen", async () => {
    const email = await managementRequestTemplate({
      ...base,
      reason: "Chargeback on invoice 2041",
      waiting: 3,
    });
    expect(email.subject).toBe("A service's request is waiting for an admin · Sajan's Org");
    expect(email.text).toContain(
      "Billing console asked to disable Alan Turing (alan@example.com) until 3 January 2027, 00:00 UTC.",
    );
    expect(email.text).toContain("Their reason: Chargeback on invoice 2041");
    expect(email.text).toContain("3 requests are waiting for an administrator now.");
    expect(email.text.split(/\s+/)).toContain("https://auth.example.com/admin/requests");
  });

  it("leaves out a reason it wasn't given, and the count when it's the only one", async () => {
    const email = await managementRequestTemplate({ ...base, waiting: 1 });
    expect(email.text).not.toContain("Their reason");
    expect(email.text).toContain("It expires on 11 December 2026 if nobody decides.");
  });

  it("escapes markup the service wrote", async () => {
    const email = await managementRequestTemplate({
      ...base,
      reason: '<img src=x onerror="alert(1)">',
      waiting: 1,
    });
    expect(email.html).not.toContain("<img src=x");
    expect(email.html).toContain("&lt;img");
  });
});

describe("email templates", () => {
  it.each([
    ["verify email", verifyEmailTemplate, "Confirm your email address"],
    ["reset password", resetPasswordTemplate, "Reset your password"],
    ["magic link", magicLinkTemplate, "Your sign-in link"],
  ] as const)(
    "%s has a subject, the link in both parts, and the expiry",
    async (_, template, subject) => {
      const email = await template({ appName: "Sajan's Org", url, expiresInMinutes: 15 });
      expect(email.subject).toBe(`${subject} · Sajan's Org`);
      expect(email.text).toContain("Sajan's Org");
      expect(email.text).toContain("15 minutes");
      // Whitespace on both sides, so a link finder takes the address and nothing else.
      expect(email.text.split(/\s+/)).toContain(url);
      expect(email.html).toContain(`href="${url.replaceAll("&", "&amp;")}"`);
      expect(email.html).not.toContain("&callbackURL"); // the raw ampersand is escaped
    },
  );

  it("the plain-text part is the message, without the header or the copy-this-address line", async () => {
    const email = await magicLinkTemplate({ appName: "Sajan's Org", url, expiresInMinutes: 1 });
    expect(email.text).toBe(
      [
        "Your sign-in link",
        "",
        "Use this link to sign in to Sajan's Org.",
        "",
        `Sign in ${url}`,
        "",
        "The link works once, for 1 minute. If you didn't ask for this, you can ignore this email.",
        "",
        "Sajan's Org",
      ].join("\n"),
    );
  });

  it("existing-account notice links to sign-in and names the reset page", async () => {
    const email = await existingAccountTemplate({
      appName: "Sajan's Org",
      loginUrl: "https://auth.example.com/login",
      resetUrl: "https://auth.example.com/forgot-password",
    });
    expect(email.subject).toContain("You already have an account");
    expect(email.html).toContain('href="https://auth.example.com/login"');
    expect(email.text.split(/\s+/)).toContain("https://auth.example.com/forgot-password");
  });

  it("escapes markup in values put into the HTML", async () => {
    const email = await magicLinkTemplate({
      appName: "Sajan's <b>Org</b>",
      url: 'https://x.test/"><script>alert(1)</script>',
      expiresInMinutes: 1,
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.html).not.toContain("<b>");
    expect(email.html).toContain("Sajan&#x27;s &lt;b&gt;Org&lt;/b&gt;");
  });

  it("shows a logo from LOGO_URL beside the name, but not an SVG, which mail apps don't show", async () => {
    const props = { appName: "Sajan's Org", url, expiresInMinutes: 5 };
    const png = await magicLinkTemplate({ ...props, logoUrl: "https://cdn.example.com/logo.png" });
    expect(png.html).toContain('src="https://cdn.example.com/logo.png"');
    const svg = await magicLinkTemplate({ ...props, logoUrl: "https://cdn.example.com/Logo.SVG" });
    expect(svg.html).not.toContain("<img");
    const none = await magicLinkTemplate(props);
    expect(none.html).not.toContain("<img");
    expect(none.html).toContain("Sajan&#x27;s Org</span>");
  });
});

describe("console provider", () => {
  it("writes one JSON line with the recipient, subject and text", async () => {
    const lines: string[] = [];
    const provider = createConsoleProvider((line) => lines.push(line));
    await provider.send({
      to: "ada@example.com",
      subject: "Hi",
      text: "Body",
      html: "<p>Body</p>",
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      to: "ada@example.com",
      subject: "Hi",
      text: "Body",
    });
  });
});

describe("smtp transport options", () => {
  const base = {
    provider: "smtp" as const,
    from: "Auth <no-reply@example.com>",
    host: "smtp.example.com",
    user: "user",
    password: "secret",
  };

  it("uses TLS from the first byte on port 465", () => {
    expect(smtpTransportOptions({ ...base, port: 465 })).toMatchObject({
      secure: true,
      requireTLS: false,
      tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    });
  });

  it("requires STARTTLS on any other port", () => {
    expect(smtpTransportOptions({ ...base, port: 587 })).toMatchObject({
      secure: false,
      requireTLS: true,
      tls: { rejectUnauthorized: true },
    });
  });
});
