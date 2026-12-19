import type { GenericEndpointContext } from "better-auth";
import { describe, expect, it } from "vitest";
import { authMethodsOf } from "./auth-methods";

function at(path: string, previous?: string): GenericEndpointContext {
  const session = previous === undefined ? null : { session: { authMethods: previous } };
  return { path, context: { session } } as unknown as GenericEndpointContext;
}

describe("authMethodsOf", () => {
  it("names how each way in signed in", () => {
    expect(authMethodsOf(at("/sign-in/email"))).toBe("pwd");
    expect(authMethodsOf(at("/two-factor/verify-totp"))).toBe("pwd otp mfa");
    expect(authMethodsOf(at("/two-factor/verify-backup-code"))).toBe("pwd mfa");
    expect(authMethodsOf(at("/magic-link/verify"))).toBe("email");
    expect(authMethodsOf(at("/callback/:id"))).toBe("fed");
    expect(authMethodsOf(at("/sso/saml2/sp/acs/:providerId"))).toBe("fed");
  });

  it("keeps what the session it replaces had proven", () => {
    expect(authMethodsOf(at("/change-password", "pwd otp mfa"))).toBe("pwd otp mfa");
    expect(authMethodsOf(at("/two-factor/verify-totp", "email"))).toBe("email pwd otp mfa");
  });

  it("records nothing it can't name", () => {
    expect(authMethodsOf(at("/admin/anything"))).toBeUndefined();
    expect(authMethodsOf(null)).toBeUndefined();
  });
});
