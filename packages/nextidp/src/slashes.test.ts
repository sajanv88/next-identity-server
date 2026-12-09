import { describe, expect, it } from "vitest";
import { resourceMetadataResponse } from "./access-token.js";
import { withoutTrailingSlashes } from "./slashes.js";

describe("withoutTrailingSlashes", () => {
  it("drops the slashes a value ends with, and only those", () => {
    expect(withoutTrailingSlashes("https://auth.example.com/")).toBe("https://auth.example.com");
    expect(withoutTrailingSlashes("https://auth.example.com///")).toBe("https://auth.example.com");
    expect(withoutTrailingSlashes("/a//b/")).toBe("/a//b");
    expect(withoutTrailingSlashes("/a")).toBe("/a");
    expect(withoutTrailingSlashes("///")).toBe("");
    expect(withoutTrailingSlashes("")).toBe("");
  });

  // CodeQL js/polynomial-redos: /\/+$/ took a second on 64,000 slashes and a letter.
  it("takes linear time on a long run of slashes that doesn't end the value", () => {
    const value = `${"/".repeat(1_000_000)}a`;
    const started = performance.now();
    expect(withoutTrailingSlashes(value)).toBe(value);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe("the protected resource metadata route", () => {
  const config = {
    issuer: "https://auth.example.com",
    audience: "https://mcp.example.com/mcp",
    resourceMetadata: {
      url: "https://mcp.example.com/.well-known/oauth-protected-resource/mcp",
      path: "/.well-known/oauth-protected-resource/mcp",
      scopes: [],
      name: undefined,
    },
  };

  it("answers its path with or without a trailing slash", () => {
    for (const path of [config.resourceMetadata.path, `${config.resourceMetadata.path}/`]) {
      const answer = resourceMetadataResponse(config, {
        method: "GET",
        url: `https://mcp.example.com${path}`,
      });
      expect(answer?.status, path).toBe(200);
    }
  });

  it("passes on a path made of slashes quickly", () => {
    const started = performance.now();
    const answer = resourceMetadataResponse(config, {
      method: "GET",
      url: `https://mcp.example.com${"/".repeat(64_000)}a`,
    });
    expect(answer).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(100);
  });
});
