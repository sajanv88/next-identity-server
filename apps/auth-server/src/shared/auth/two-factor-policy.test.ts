import { describe, expect, it } from "vitest";
import { mustSetUpTwoFactor, twoFactorRequired } from "./two-factor-policy";

const policy = { requiredForAdmins: false, requiredDomains: ["acme.example"] };

describe("twoFactorRequired", () => {
  it("covers the managed accounts of an organization that requires it, subdomains included", () => {
    expect(twoFactorRequired({ email: "ada@acme.example" }, policy)).toBe(true);
    expect(twoFactorRequired({ email: "ada@eu.acme.example" }, policy)).toBe(true);
    expect(twoFactorRequired({ email: "pat@example.com" }, policy)).toBe(false);
    expect(twoFactorRequired({ email: "eve@notacme.example" }, policy)).toBe(false);
  });

  it("leaves admins to the deployment's own rule", () => {
    expect(twoFactorRequired({ email: "root@acme.example", role: "admin" }, policy)).toBe(false);
    const forAdmins = { ...policy, requiredForAdmins: true };
    expect(twoFactorRequired({ email: "root@example.com", role: "admin" }, forAdmins)).toBe(true);
  });

  it("still follows what an admin required of one person", () => {
    expect(twoFactorRequired({ email: "pat@example.com", twoFactorRequired: true }, policy)).toBe(
      true,
    );
  });
});

describe("mustSetUpTwoFactor", () => {
  it("asks until it's on, except in a session through a company's identity provider", () => {
    const ada = { email: "ada@acme.example" };
    expect(mustSetUpTwoFactor(ada, policy)).toBe(true);
    expect(mustSetUpTwoFactor({ ...ada, twoFactorEnabled: true }, policy)).toBe(false);
    expect(mustSetUpTwoFactor(ada, policy, { ssoProviderId: "acme" })).toBe(false);
  });
});
