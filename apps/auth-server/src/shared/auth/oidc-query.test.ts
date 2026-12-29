import { describe, expect, it } from "vitest";
import { authorizeUrlFrom, loginHintOf, promptsOf, signedOidcQuery } from "./oidc-query";

const signed =
  "response_type=code&client_id=abc&redirect_uri=https%3A%2F%2Fapp.example.com%2Fcb" +
  "&scope=openid+email&state=s1&nonce=n1&code_challenge=ch&code_challenge_method=S256" +
  "&exp=1795273298&ba_iat=1&ba_param=client_id&ba_param=scope&sig=abc%3D";

describe("signedOidcQuery", () => {
  it("passes a signed authorization query on unchanged", () => {
    expect(signedOidcQuery(signed)).toBe(new URLSearchParams(signed).toString());
    expect(signedOidcQuery(`?${signed}`)).toBe(new URLSearchParams(signed).toString());
  });

  it("is empty without a signature or a client", () => {
    expect(signedOidcQuery("client_id=abc&response_type=code")).toBe("");
    expect(signedOidcQuery("sig=x")).toBe("");
    expect(signedOidcQuery({})).toBe("");
  });

  it("reads Next's searchParams objects, repeated keys included", () => {
    const query = signedOidcQuery({ client_id: "abc", sig: "x", ba_param: ["a", "b"] });
    expect(new URLSearchParams(query).getAll("ba_param")).toEqual(["a", "b"]);
  });
});

describe("authorizeUrlFrom", () => {
  it("rebuilds the authorization request without the signature", () => {
    const url = new URL(authorizeUrlFrom(signed) ?? "", "https://auth.example.com");
    expect(url.pathname).toBe("/api/auth/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "abc",
      redirect_uri: "https://app.example.com/cb",
      scope: "openid email",
      state: "s1",
      nonce: "n1",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });

  it("keeps the app's hints: who signs in, in which language, to which organization", () => {
    const id = "0b0f6a3e-5d43-4c1e-9a41-1d2c3b4a5f60";
    const query = `response_type=code&client_id=a&login_hint=a%40acme.example&ui_locales=nl&organization=${id}`;
    const url = new URL(authorizeUrlFrom(query) ?? "", "https://x.example");
    expect(url.searchParams.get("login_hint")).toBe("a@acme.example");
    expect(url.searchParams.get("ui_locales")).toBe("nl");
    expect(url.searchParams.get("organization")).toBe(id);
  });

  it("drops anything that isn't an authorization parameter", () => {
    const url = authorizeUrlFrom("response_type=code&client_id=a&returnTo=//evil&error=x") ?? "";
    expect(url).not.toContain("returnTo");
    expect(url).not.toContain("error");
  });

  it("is undefined when there's no authorization request", () => {
    expect(authorizeUrlFrom("")).toBeUndefined();
    expect(authorizeUrlFrom({ client_id: "a" })).toBeUndefined();
  });

  it("for a fresh sign-in, drops prompt=login and max_age but keeps other prompts", () => {
    const query = "response_type=code&client_id=a&prompt=login+consent&max_age=0";
    const url = new URL(authorizeUrlFrom(query, { freshSignIn: true }) ?? "", "https://x.example");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.has("max_age")).toBe(false);

    const onlyLogin = authorizeUrlFrom("response_type=code&client_id=a&prompt=login", {
      freshSignIn: true,
    });
    expect(onlyLogin).not.toContain("prompt");
    // Without the option, the app's demand stands (a restart must still ask to log in).
    expect(authorizeUrlFrom(query)).toContain("prompt=login");
  });

  it("asks a restart for the fresh sign-in the signed query was marked with, as a max_age", () => {
    const seconds = Math.floor(Date.now() / 1000);
    const maxAgeOf = (query: string, options = {}) =>
      new URL(authorizeUrlFrom(query, options) ?? "", "https://x.example").searchParams.get(
        "max_age",
      );
    const marked = `response_type=code&client_id=a&nis_fresh=${seconds - 600}`;
    expect(Number(maxAgeOf(marked))).toBeGreaterThanOrEqual(600);
    expect(Number(maxAgeOf(marked))).toBeLessThan(605);
    expect(maxAgeOf(`${marked}&max_age=30`)).toBe("30");
    expect(maxAgeOf(`response_type=code&client_id=a&nis_fresh=${seconds + 60}`)).toBe("0");
    expect(authorizeUrlFrom(marked)).not.toContain("nis_fresh");
    expect(maxAgeOf(marked, { freshSignIn: true })).toBeNull();
  });
});

describe("an invitation's prompt=create", () => {
  const invitation =
    "response_type=code&client_id=a&prompt=create+consent&login_hint=ada%40acme.example";

  it("is dropped once the person has signed in, or when asked", () => {
    const fresh = new URL(
      authorizeUrlFrom(invitation, { freshSignIn: true }) ?? "",
      "https://x.example",
    );
    expect(fresh.searchParams.get("prompt")).toBe("consent");
    const without = new URL(
      authorizeUrlFrom(invitation, { withoutPrompts: ["create"] }) ?? "",
      "https://x.example",
    );
    expect(without.searchParams.get("prompt")).toBe("consent");
    expect(without.searchParams.get("login_hint")).toBe("ada@acme.example");
    const kept = new URL(authorizeUrlFrom(invitation) ?? "", "https://x.example");
    expect(kept.searchParams.get("prompt")).toBe("create consent");
  });

  it("reads the prompts and the hinted email", () => {
    expect([...promptsOf(invitation)]).toEqual(["create", "consent"]);
    expect(promptsOf("client_id=a").size).toBe(0);
    expect(loginHintOf(invitation)).toBe("ada@acme.example");
    expect(loginHintOf("login_hint=ada")).toBeUndefined();
  });
});
