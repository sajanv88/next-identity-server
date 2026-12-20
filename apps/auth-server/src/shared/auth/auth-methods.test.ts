import type { GenericEndpointContext } from "better-auth";
import { describe, expect, it } from "vitest";
import { authMethodsOf } from "./auth-methods";

function at(path: string, previous?: string): GenericEndpointContext {
  const session =
    previous === undefined ? null : { session: { userId: "user-1", authMethods: previous } };
  return { path, context: { session } } as unknown as GenericEndpointContext;
}

describe("authMethodsOf", () => {
  it("names how each way in signed in", () => {
    expect(authMethodsOf(at("/sign-in/email"), "user-1")).toBe("pwd");
    expect(authMethodsOf(at("/two-factor/verify-totp"), "user-1")).toBe("pwd otp mfa");
    expect(authMethodsOf(at("/two-factor/verify-backup-code"), "user-1")).toBe("pwd mfa");
    expect(authMethodsOf(at("/magic-link/verify"), "user-1")).toBe("email");
    expect(authMethodsOf(at("/callback/:id"), "user-1")).toBe("fed");
    expect(authMethodsOf(at("/sso/saml2/sp/acs/:providerId"), "user-1")).toBe("fed");
  });

  it("keeps what the session it replaces had proven", () => {
    expect(authMethodsOf(at("/change-password", "pwd otp mfa"), "user-1")).toBe("pwd otp mfa");
    expect(authMethodsOf(at("/two-factor/verify-totp", "email"), "user-1")).toBe(
      "email pwd otp mfa",
    );
  });

  it("keeps nothing from another person's session", () => {
    expect(authMethodsOf(at("/verify-email", "pwd otp mfa"), "user-2")).toBe("email");
  });

  it("records nothing it can't name", () => {
    expect(authMethodsOf(at("/admin/anything"), "user-1")).toBeUndefined();
    expect(authMethodsOf(null, "user-1")).toBeUndefined();
  });
});
