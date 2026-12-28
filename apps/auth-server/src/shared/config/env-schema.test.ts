import { describe, expect, it } from "vitest";
import { mcpClientHostAllowed, parseEnv } from "./env-schema";

const secret = "q3J8v1Zx9LmT0pR7sW2yN5cB4dF6gH8k";

const valid = {
  NODE_ENV: "development",
  DATABASE_URL: "postgres://app:app@127.0.0.1:5432/auth_server",
  BETTER_AUTH_SECRET: secret,
  BETTER_AUTH_URL: "http://auth.localtest.me:3000",
  COOKIE_DOMAIN: ".localtest.me",
  TRUSTED_ORIGINS: "http://app.localtest.me:3001, http://other.localtest.me:3002",
  EMAIL_PROVIDER: "console",
  EMAIL_FROM: "Auth <no-reply@localtest.me>",
};

const production = {
  ...valid,
  NODE_ENV: "production",
  BETTER_AUTH_URL: "https://auth.example.com",
  COOKIE_DOMAIN: ".example.com",
  TRUSTED_ORIGINS: "https://app.example.com",
  TRUSTED_PROXIES: "10.0.0.0/8, 192.168.1.10, fd00::/8",
  EMAIL_PROVIDER: "smtp",
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "465",
  SMTP_USER: "user",
  SMTP_PASSWORD: "app-password",
};

function errorsFor(source: Record<string, string | undefined>): string[] {
  const result = parseEnv(source);
  return result.ok ? [] : result.errors;
}

describe("parseEnv", () => {
  it("parses a local development environment", () => {
    const result = parseEnv(valid);
    expect(result).toEqual({
      ok: true,
      env: expect.objectContaining({
        isProduction: false,
        betterAuthUrl: "http://auth.localtest.me:3000",
        cookieDomain: ".localtest.me",
        trustedOrigins: ["http://app.localtest.me:3001", "http://other.localtest.me:3002"],
        trustedProxies: [],
        email: { provider: "console", from: "Auth <no-reply@localtest.me>" },
      }),
    });
  });

  it("parses a production environment with SMTP", () => {
    const result = parseEnv(production);
    if (!result.ok) throw new Error(result.errors.join("; "));
    expect(result.env.trustedProxies).toEqual(["10.0.0.0/8", "192.168.1.10", "fd00::/8"]);
    expect(result.env.email).toEqual({
      provider: "smtp",
      from: "Auth <no-reply@localtest.me>",
      host: "smtp.example.com",
      port: 465,
      user: "user",
      password: "app-password",
    });
  });

  it("turns cross-subdomain cookies off when COOKIE_DOMAIN is empty", () => {
    const result = parseEnv({ ...valid, COOKIE_DOMAIN: "" });
    expect(result.ok && result.env.cookieDomain).toBeUndefined();
  });

  it.each([
    ["short", "too-short", "at least 32"],
    ["Better Auth's default", "better-auth-secret-12345678901234567890", "published default"],
    ["a repeated pattern", "a".repeat(40), "random"],
  ])("rejects a %s secret", (_, value, message) => {
    expect(errorsFor({ ...valid, BETTER_AUTH_SECRET: value }).join()).toContain(message);
  });

  it.each([
    "https://*.example.com",
    "https://app.example.com/path",
    "app.example.com",
    "ftp://app.example.com",
  ])("rejects %s as a trusted origin", (origin) => {
    expect(errorsFor({ ...valid, TRUSTED_ORIGINS: origin }).join()).toContain("TRUSTED_ORIGINS");
  });

  it("rejects a cookie domain that isn't a parent of the auth server's host", () => {
    expect(errorsFor({ ...valid, COOKIE_DOMAIN: ".example.com" }).join()).toContain(
      "COOKIE_DOMAIN must be a parent domain",
    );
  });

  it.each(["10.0.0.0/33", "not-an-ip", "10.0.0.0/8/1"])(
    "rejects %s as a trusted proxy",
    (proxy) => {
      expect(errorsFor({ ...valid, TRUSTED_PROXIES: proxy }).join()).toContain("TRUSTED_PROXIES");
    },
  );

  it("requires the SMTP settings when the provider is smtp", () => {
    const errors = errorsFor({ ...valid, EMAIL_PROVIDER: "smtp" });
    expect(errors).toEqual(
      expect.arrayContaining([
        "SMTP_HOST is required when EMAIL_PROVIDER is smtp",
        "SMTP_USER is required when EMAIL_PROVIDER is smtp",
        "SMTP_PASSWORD is required when EMAIL_PROVIDER is smtp",
      ]),
    );
  });

  it("refuses console email, http URLs and http origins in production", () => {
    const errors = errorsFor({
      ...production,
      EMAIL_PROVIDER: "console",
      BETTER_AUTH_URL: "http://auth.example.com",
      TRUSTED_ORIGINS: "http://app.example.com",
    }).join();
    expect(errors).toContain("EMAIL_PROVIDER must be smtp in production");
    expect(errors).toContain("BETTER_AUTH_URL must be https in production");
    expect(errors).toContain("TRUSTED_ORIGINS must all be https in production");
  });

  it("never puts a value in an error message", () => {
    const errors = errorsFor({ ...valid, BETTER_AUTH_SECRET: "leaky-secret-value" }).join();
    expect(errors).not.toContain("leaky-secret-value");
  });

  it("leaves Turnstile off unless both keys are set, and refuses half of them", () => {
    const off = parseEnv({ ...valid, TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: " " });
    expect(off.ok && off.env.turnstile).toBeUndefined();

    const on = parseEnv({ ...valid, TURNSTILE_SITE_KEY: " site ", TURNSTILE_SECRET_KEY: "secret" });
    expect(on.ok && on.env.turnstile).toEqual({ siteKey: "site", secretKey: "secret" });

    expect(errorsFor({ ...valid, TURNSTILE_SITE_KEY: "site" })).toEqual([
      "TURNSTILE_SECRET_KEY is required when TURNSTILE_SITE_KEY is set",
    ]);
    expect(errorsFor({ ...valid, TURNSTILE_SECRET_KEY: "secret" })).toEqual([
      "TURNSTILE_SITE_KEY is required when TURNSTILE_SECRET_KEY is set",
    ]);
  });

  it("turns each sign-in provider on with its client ID and secret, and leaves the rest off", () => {
    const none = parseEnv(valid);
    expect(none.ok && none.env.social).toEqual({});

    const some = parseEnv({
      ...valid,
      GOOGLE_CLIENT_ID: "google-id",
      GOOGLE_CLIENT_SECRET: "google-secret",
      GITHUB_CLIENT_ID: " ",
      MICROSOFT_CLIENT_ID: "microsoft-id",
      MICROSOFT_CLIENT_SECRET: "microsoft-secret",
    });
    expect(some.ok && some.env.social).toEqual({
      google: { clientId: "google-id", clientSecret: "google-secret" },
      microsoft: {
        clientId: "microsoft-id",
        clientSecret: "microsoft-secret",
        tenantId: "common",
      },
    });
  });

  it("refuses half a provider", () => {
    expect(errorsFor({ ...valid, GITHUB_CLIENT_ID: "id" })).toEqual([
      "GITHUB_CLIENT_SECRET is required when GITHUB_CLIENT_ID is set",
    ]);
    expect(errorsFor({ ...valid, MICROSOFT_CLIENT_SECRET: "secret" })).toEqual([
      "MICROSOFT_CLIENT_ID is required when MICROSOFT_CLIENT_SECRET is set",
    ]);
  });

  it("needs every SSO setting for the OIDC provider, and https discovery in production", () => {
    const sso = {
      SSO_NAME: "Okta",
      SSO_DISCOVERY_URL: "https://example.okta.com/.well-known/openid-configuration",
      SSO_CLIENT_ID: "sso-id",
      SSO_CLIENT_SECRET: "sso-secret",
    };
    const on = parseEnv({ ...valid, ...sso, MICROSOFT_TENANT_ID: "contoso.onmicrosoft.com" });
    expect(on.ok && on.env.social.sso).toEqual({
      name: "Okta",
      discoveryUrl: sso.SSO_DISCOVERY_URL,
      clientId: "sso-id",
      clientSecret: "sso-secret",
    });
    expect(errorsFor({ ...valid, SSO_CLIENT_ID: "sso-id" })).toEqual([
      "SSO_NAME is required when any SSO_* setting is set",
      "SSO_DISCOVERY_URL is required when any SSO_* setting is set",
      "SSO_CLIENT_SECRET is required when any SSO_* setting is set",
    ]);
    expect(
      errorsFor({ ...production, ...sso, SSO_DISCOVERY_URL: "http://sso.internal/.well-known" }),
    ).toEqual(["SSO_DISCOVERY_URL must be https in production"]);
    expect(errorsFor({ ...valid, MICROSOFT_TENANT_ID: "not a tenant" })).toEqual([
      "MICROSOFT_TENANT_ID must be a tenant ID or name",
    ]);
  });

  it("offers no APIs unless OAUTH_RESOURCES and OAUTH_API_SCOPES name some", () => {
    const off = parseEnv(valid);
    expect(off.ok && off.env.oauth).toEqual({
      resources: [],
      resourceLifetimes: {},
      mcpResources: [],
      apiScopes: [],
      mcpClientHosts: { allowed: "none" },
      clientRegistration: "off",
      organizationApi: false,
    });

    const on = parseEnv({
      ...valid,
      OAUTH_RESOURCES: "https://api.example.com, http://api.localtest.me:4000/v1",
      OAUTH_API_SCOPES: "crm, booking invoicing:read",
    });
    expect(on.ok && on.env.oauth).toEqual({
      resources: ["https://api.example.com", "http://api.localtest.me:4000/v1"],
      resourceLifetimes: {},
      mcpResources: [],
      apiScopes: ["crm", "booking", "invoicing:read"],
      mcpClientHosts: { allowed: "none" },
      clientRegistration: "off",
      organizationApi: false,
    });
  });

  it("gives tokens their default lifetimes, or the ones set, as durations", () => {
    const defaults = parseEnv(valid);
    expect(defaults.ok && defaults.env.tokenLifetimes).toEqual({
      accessToken: 600,
      idToken: 600,
      refreshToken: 30 * 86400,
    });
    const empty = parseEnv({
      ...valid,
      ACCESS_TOKEN_LIFETIME: "",
      ID_TOKEN_LIFETIME: " ",
      REFRESH_TOKEN_LIFETIME: "",
    });
    expect(empty.ok && empty.env.tokenLifetimes).toEqual(
      defaults.ok && defaults.env.tokenLifetimes,
    );
    const set = parseEnv({
      ...valid,
      ACCESS_TOKEN_LIFETIME: "90",
      ID_TOKEN_LIFETIME: "1h",
      REFRESH_TOKEN_LIFETIME: " 7d ",
    });
    expect(set.ok && set.env.tokenLifetimes).toEqual({
      accessToken: 90,
      idToken: 3600,
      refreshToken: 7 * 86400,
    });
    expect(
      parseEnv({ ...valid, ACCESS_TOKEN_LIFETIME: "5m" }).ok &&
        parseEnv({ ...valid, ACCESS_TOKEN_LIFETIME: "300s" }),
    ).toMatchObject({ env: { tokenLifetimes: { accessToken: 300 } } });
  });

  it("refuses token lifetimes out of bounds, not durations, or a refresh token no longer than access", () => {
    const access =
      "ACCESS_TOKEN_LIFETIME must be a duration between 1 minute and 1 day, such as 10m";
    for (const value of ["59", "25h", "10 minutes", "-5m", "1.5h", "10w"]) {
      expect(errorsFor({ ...valid, ACCESS_TOKEN_LIFETIME: value })).toEqual([access]);
    }
    expect(errorsFor({ ...valid, ID_TOKEN_LIFETIME: "2d" })).toEqual([
      "ID_TOKEN_LIFETIME must be a duration between 1 minute and 1 day, such as 10m",
    ]);
    expect(errorsFor({ ...valid, REFRESH_TOKEN_LIFETIME: "30m" })).toEqual([
      "REFRESH_TOKEN_LIFETIME must be a duration between 1 hour and 365 days, such as 30d",
    ]);
    expect(errorsFor({ ...valid, REFRESH_TOKEN_LIFETIME: "366d" })).toEqual([
      "REFRESH_TOKEN_LIFETIME must be a duration between 1 hour and 365 days, such as 30d",
    ]);
    expect(
      errorsFor({ ...valid, ACCESS_TOKEN_LIFETIME: "2h", REFRESH_TOKEN_LIFETIME: "2h" }),
    ).toEqual(["REFRESH_TOKEN_LIFETIME must be longer than ACCESS_TOKEN_LIFETIME"]);
  });

  it("takes an API's own, shorter lifetimes after its URI", () => {
    const result = parseEnv({
      ...valid,
      OAUTH_RESOURCES:
        "https://crm.example.com access=5m refresh=8h, https://booking.example.com, https://pay.example.com  refresh=1d",
    });
    expect(result.ok && result.env.oauth).toMatchObject({
      resources: [
        "https://crm.example.com",
        "https://booking.example.com",
        "https://pay.example.com",
      ],
      resourceLifetimes: {
        "https://crm.example.com": { accessToken: 300, refreshToken: 8 * 3600 },
        "https://pay.example.com": { refreshToken: 86400 },
      },
    });
  });

  it("lets MCP clients sign in from no host, any host, or the hosts MCP_CLIENT_HOSTS lists", () => {
    const hosts = (value: string | undefined) => {
      const result = parseEnv({ ...valid, MCP_CLIENT_HOSTS: value });
      return result.ok ? result.env.oauth.mcpClientHosts : result.errors;
    };
    expect(hosts(undefined)).toEqual({ allowed: "none" });
    expect(hosts(" ")).toEqual({ allowed: "none" });
    expect(hosts("*")).toEqual({ allowed: "any" });
    expect(hosts("Claude.ai, *.example.com")).toEqual({
      allowed: "hosts",
      hosts: ["claude.ai", "*.example.com"],
    });
    expect(hosts("*, claude.ai")).toEqual(["MCP_CLIENT_HOSTS must be * alone, or a list of hosts"]);
    for (const value of [
      "https://claude.ai",
      "claude.ai/x",
      "*example.com",
      "a..b",
      "localhost:3000",
    ]) {
      expect(hosts(value)).toEqual([
        "MCP_CLIENT_HOSTS must be *, or hosts such as claude.ai and *.example.com, comma separated",
      ]);
    }
  });

  it("serves the management API only with MANAGEMENT_API=true, as an API with its two scopes", () => {
    const oauth = (extra: Record<string, string>) => {
      const result = parseEnv({ ...valid, ...extra });
      return result.ok ? result.env.oauth : result.errors;
    };
    const management = `${valid.BETTER_AUTH_URL}/api/auth/management`;
    expect(oauth({})).not.toHaveProperty("managementResource");
    expect(oauth({ MANAGEMENT_API: "false" })).not.toHaveProperty("managementResource");
    expect(
      oauth({
        MANAGEMENT_API: "true",
        OAUTH_RESOURCES: "https://api.example.com",
        OAUTH_API_SCOPES: "crm",
      }),
    ).toMatchObject({
      managementResource: management,
      resources: ["https://api.example.com", management],
      apiScopes: ["crm", "management:users.read", "management:users.manage"],
    });
    expect(oauth({ MANAGEMENT_API: "yes" })).toEqual(['MANAGEMENT_API must be "true" or "false"']);
    expect(oauth({ OAUTH_API_SCOPES: "management:users.read" })).toEqual([
      "OAUTH_API_SCOPES must not use management: or organizations:, the server's own",
    ]);
    expect(oauth({ MANAGEMENT_API: "true", OAUTH_RESOURCES: management })).toEqual([
      "OAUTH_RESOURCES must not list the management API: MANAGEMENT_API=true adds it",
    ]);
  });

  it("serves the organization API only on the management API", () => {
    const oauth = (extra: Record<string, string>) => {
      const result = parseEnv({ ...valid, ...extra });
      return result.ok ? result.env.oauth : result.errors;
    };
    expect(oauth({ MANAGEMENT_API: "true" })).toMatchObject({ organizationApi: false });
    expect(oauth({ MANAGEMENT_API: "true", ORGANIZATION_API: "true" })).toMatchObject({
      organizationApi: true,
      apiScopes: [
        "management:users.read",
        "management:users.manage",
        "organizations:manage",
        "organizations:accounts",
      ],
    });
    expect(oauth({ ORGANIZATION_API: "true" })).toEqual([
      "ORGANIZATION_API needs MANAGEMENT_API=true: it's served on the management API",
    ]);
    expect(oauth({ OAUTH_API_SCOPES: "organizations:manage" })).toEqual([
      "OAUTH_API_SCOPES must not use management: or organizations:, the server's own",
    ]);
  });

  it("keeps the management API's tokens short: five minutes, or what MANAGEMENT_TOKEN_LIFETIME says", () => {
    const lifetimes = (extra: Record<string, string>) => {
      const result = parseEnv({ ...valid, MANAGEMENT_API: "true", ...extra });
      return result.ok ? result.env.oauth.resourceLifetimes : result.errors;
    };
    const management = `${valid.BETTER_AUTH_URL}/api/auth/management`;
    expect(lifetimes({})).toEqual({ [management]: { accessToken: 300 } });
    expect(lifetimes({ ACCESS_TOKEN_LIFETIME: "2m" })).toEqual({
      [management]: { accessToken: 120 },
    });
    expect(lifetimes({ MANAGEMENT_TOKEN_LIFETIME: "90s" })).toEqual({
      [management]: { accessToken: 90 },
    });
    expect(lifetimes({ MANAGEMENT_TOKEN_LIFETIME: "30m" })).toEqual([
      "MANAGEMENT_TOKEN_LIFETIME must not be longer than ACCESS_TOKEN_LIFETIME",
    ]);
    expect(lifetimes({ MANAGEMENT_TOKEN_LIFETIME: "10s" })).toEqual([
      "MANAGEMENT_TOKEN_LIFETIME must be a duration between 1 minute and 1 day, such as 5m",
    ]);
  });

  it("turns client registration off, on with a token, or open, and only with an MCP server", () => {
    const mode = (value: string | undefined, resources = "https://mcp.example.com/mcp mcp") => {
      const result = parseEnv({
        ...valid,
        OAUTH_RESOURCES: resources,
        CLIENT_REGISTRATION: value,
      });
      return result.ok ? result.env.oauth.clientRegistration : result.errors;
    };
    expect(mode(undefined)).toBe("off");
    expect(mode("")).toBe("off");
    expect(mode("token")).toBe("token");
    expect(mode("open")).toBe("open");
    expect(mode("yes")).toEqual(['CLIENT_REGISTRATION must be "off", "token" or "open"']);
    expect(mode("open", "https://api.example.com")).toEqual([
      "CLIENT_REGISTRATION needs an MCP server: mark one in OAUTH_RESOURCES with mcp after its URL",
    ]);
    expect(mode("off", "https://api.example.com")).toBe("off");
  });

  it("matches a metadata document's host exactly, or as a subdomain of a pattern", () => {
    const policy = { allowed: "hosts", hosts: ["claude.ai", "*.example.com"] } as const;
    expect(mcpClientHostAllowed(policy, "claude.ai")).toBe(true);
    expect(mcpClientHostAllowed(policy, "CLAUDE.AI")).toBe(true);
    expect(mcpClientHostAllowed(policy, "evil-claude.ai")).toBe(false);
    expect(mcpClientHostAllowed(policy, "claude.ai.evil.com")).toBe(false);
    expect(mcpClientHostAllowed(policy, "app.example.com")).toBe(true);
    expect(mcpClientHostAllowed(policy, "a.b.example.com")).toBe(true);
    // The pattern is for subdomains: the domain itself isn't one.
    expect(mcpClientHostAllowed(policy, "example.com")).toBe(false);
    expect(mcpClientHostAllowed(policy, "notexample.com")).toBe(false);
    expect(mcpClientHostAllowed({ allowed: "any" }, "anything.dev")).toBe(true);
    expect(mcpClientHostAllowed({ allowed: "none" }, "claude.ai")).toBe(false);
  });

  it("marks the APIs that are MCP servers, with or beside their own lifetimes", () => {
    const result = parseEnv({
      ...valid,
      OAUTH_RESOURCES:
        "https://mcp.example.com/mcp mcp, https://api.example.com, https://tools.example.com access=5m mcp",
    });
    expect(result.ok && result.env.oauth).toMatchObject({
      resources: [
        "https://mcp.example.com/mcp",
        "https://api.example.com",
        "https://tools.example.com",
      ],
      mcpResources: ["https://mcp.example.com/mcp", "https://tools.example.com"],
      resourceLifetimes: { "https://tools.example.com": { accessToken: 300 } },
    });
    for (const entry of ["https://mcp.example.com mcp mcp", "https://mcp.example.com MCP"]) {
      expect(errorsFor({ ...valid, OAUTH_RESOURCES: entry })).toEqual([
        "OAUTH_RESOURCES.0 takes its options after a space, once each: access=5m, refresh=8h or mcp",
      ]);
    }
    expect(errorsFor({ ...production, OAUTH_RESOURCES: "http://mcp.internal/mcp mcp" })).toEqual([
      "OAUTH_RESOURCES must all be https in production",
    ]);
  });

  it("refuses an API's lifetimes that are malformed, out of bounds, or longer than the server's", () => {
    const malformed =
      "OAUTH_RESOURCES.0 takes its options after a space, once each: access=5m, refresh=8h or mcp";
    for (const entry of [
      "https://api.example.com access",
      "https://api.example.com ttl=5m",
      "https://api.example.com access=soon",
      "https://api.example.com access=5m access=6m",
    ]) {
      expect(errorsFor({ ...valid, OAUTH_RESOURCES: entry })).toEqual([malformed]);
    }
    expect(errorsFor({ ...valid, OAUTH_RESOURCES: "https://api.example.com access=30s" })).toEqual([
      "OAUTH_RESOURCES.0 has an access lifetime between 1 minute and 1 day, and a refresh lifetime between 1 hour and 365 days",
    ]);
    expect(errorsFor({ ...valid, OAUTH_RESOURCES: "https://api.example.com access=1h" })).toEqual([
      "OAUTH_RESOURCES access lifetimes must not be longer than ACCESS_TOKEN_LIFETIME",
    ]);
    expect(errorsFor({ ...valid, OAUTH_RESOURCES: "https://api.example.com refresh=60d" })).toEqual(
      ["OAUTH_RESOURCES refresh lifetimes must not be longer than REFRESH_TOKEN_LIFETIME"],
    );
    expect(
      errorsFor({
        ...valid,
        ACCESS_TOKEN_LIFETIME: "1h",
        OAUTH_RESOURCES: "https://api.example.com access=1h",
      }),
    ).toEqual([]);
    // Still one resource per identifier, lifetimes or not.
    expect(
      errorsFor({
        ...valid,
        OAUTH_RESOURCES: "https://api.example.com access=5m, https://api.example.com",
      }),
    ).toEqual(["OAUTH_RESOURCES must not list a resource twice"]);
  });

  it("refuses resources that aren't plain absolute URIs, and http ones in production", () => {
    for (const resource of ["api.example.com", "https://api.example.com/#x", "https://a/?q=1"]) {
      expect(errorsFor({ ...valid, OAUTH_RESOURCES: resource })).toEqual([
        "OAUTH_RESOURCES.0 must be absolute URIs such as https://api.example.com, without ? or #",
      ]);
    }
    expect(errorsFor({ ...production, OAUTH_RESOURCES: "http://api.internal" })).toEqual([
      "OAUTH_RESOURCES must all be https in production",
    ]);
    expect(
      errorsFor({ ...valid, OAUTH_RESOURCES: "https://api.example.com,https://api.example.com" }),
    ).toEqual(["OAUTH_RESOURCES must not list a resource twice"]);
  });

  it("refuses API scopes that aren't lowercase names, repeat, or reuse an OpenID Connect one", () => {
    expect(errorsFor({ ...valid, OAUTH_API_SCOPES: "CRM" })).toEqual([
      "OAUTH_API_SCOPES.0 must be lowercase scope names such as crm or crm:read",
    ]);
    expect(errorsFor({ ...valid, OAUTH_API_SCOPES: "crm email" })).toEqual([
      "OAUTH_API_SCOPES.1 must not repeat an OpenID Connect scope",
    ]);
    expect(errorsFor({ ...valid, OAUTH_API_SCOPES: "crm,crm" })).toEqual([
      "OAUTH_API_SCOPES must not list a scope twice",
    ]);
  });

  it("requires two-factor of admins only when TWO_FACTOR_REQUIRED_FOR_ADMINS is true", () => {
    for (const TWO_FACTOR_REQUIRED_FOR_ADMINS of [undefined, "", "false"]) {
      const result = parseEnv({ ...valid, TWO_FACTOR_REQUIRED_FOR_ADMINS });
      expect(result.ok && result.env.twoFactorRequiredForAdmins).toBe(false);
    }
    const on = parseEnv({ ...valid, TWO_FACTOR_REQUIRED_FOR_ADMINS: "true" });
    expect(on.ok && on.env.twoFactorRequiredForAdmins).toBe(true);
    // A typo must not turn a security setting off without a word.
    expect(errorsFor({ ...valid, TWO_FACTOR_REQUIRED_FOR_ADMINS: "yes" })).toEqual([
      'TWO_FACTOR_REQUIRED_FOR_ADMINS must be "true" or "false"',
    ]);
  });

  it("turns the account picker on only with ACCOUNT_PICKER=true", () => {
    for (const ACCOUNT_PICKER of [undefined, "", "false"]) {
      const result = parseEnv({ ...valid, ACCOUNT_PICKER });
      expect(result.ok && result.env.accountPicker).toBe(false);
    }
    const on = parseEnv({ ...valid, ACCOUNT_PICKER: "true" });
    expect(on.ok && on.env.accountPicker).toBe(true);
    expect(errorsFor({ ...valid, ACCOUNT_PICKER: "yes" })).toEqual([
      'ACCOUNT_PICKER must be "true" or "false"',
    ]);
  });

  it("turns passkeys on only with PASSKEYS=true, bound to the host unless PASSKEY_RP_ID says", () => {
    for (const PASSKEYS of [undefined, "", "false"]) {
      const result = parseEnv({ ...valid, PASSKEYS });
      expect(result.ok && result.env.passkeys).toBeUndefined();
    }
    const on = parseEnv({ ...valid, PASSKEYS: "true" });
    expect(on.ok && on.env.passkeys).toEqual({ rpId: "auth.localtest.me" });
    const parent = parseEnv({ ...valid, PASSKEYS: "true", PASSKEY_RP_ID: "LocalTest.me" });
    expect(parent.ok && parent.env.passkeys).toEqual({ rpId: "localtest.me" });

    expect(errorsFor({ ...valid, PASSKEYS: "yes" })).toEqual([
      'PASSKEYS must be "true" or "false"',
    ]);
    expect(errorsFor({ ...valid, PASSKEYS: "true", PASSKEY_RP_ID: "example.com" })).toEqual([
      "PASSKEY_RP_ID must be the auth server's host (auth.localtest.me) or a parent domain of it",
    ]);
    expect(
      errorsFor({ ...valid, PASSKEYS: "true", PASSKEY_RP_ID: "https://localtest.me" }),
    ).toEqual(["PASSKEY_RP_ID must be a bare hostname: no scheme, port or path"]);
    // A typo in the flag must not leave a binding nobody uses.
    expect(errorsFor({ ...valid, PASSKEY_RP_ID: "localtest.me" })).toEqual([
      "PASSKEY_RP_ID is set, but PASSKEYS isn't true",
    ]);
  });

  it("serves directory sync only with SCIM=true, on the organization API, with its own secret", () => {
    const secret = "scim-token-secret-0123456789abcdefghij";
    const apis = { MANAGEMENT_API: "true", ORGANIZATION_API: "true" };
    for (const SCIM of [undefined, "", "false"]) {
      const result = parseEnv({ ...valid, ...apis, SCIM, SCIM_TOKEN_SECRET: secret });
      expect(result.ok && result.env.scim).toBeUndefined();
    }
    const on = parseEnv({ ...valid, ...apis, SCIM: "true", SCIM_TOKEN_SECRET: secret });
    expect(on.ok && on.env.scim).toEqual({ tokenSecret: secret });

    expect(errorsFor({ ...valid, SCIM: "true", SCIM_TOKEN_SECRET: secret })).toEqual([
      "SCIM needs ORGANIZATION_API=true: directory sync belongs to organizations",
    ]);
    expect(errorsFor({ ...valid, ...apis, SCIM: "true" })).toEqual([
      "SCIM_TOKEN_SECRET is required when SCIM is true",
    ]);
    expect(errorsFor({ ...valid, ...apis, SCIM: "true", SCIM_TOKEN_SECRET: "abcdefgh12" })).toEqual(
      ["SCIM_TOKEN_SECRET must be at least 32 characters (openssl rand -base64 32)"],
    );
    expect(
      errorsFor({
        ...valid,
        ...apis,
        SCIM: "true",
        SCIM_TOKEN_SECRET: valid.BETTER_AUTH_SECRET,
      }),
    ).toEqual(["SCIM_TOKEN_SECRET must not be BETTER_AUTH_SECRET"]);
  });

  it("offers English only unless LOCALES names more, each a language it ships", () => {
    const plain = parseEnv(valid);
    expect(plain.ok && plain.env.locales).toEqual({ enabled: ["en"], defaultLocale: "en" });
    const three = parseEnv({ ...valid, LOCALES: "ta, en,nl,ta" });
    // In the shipped order, once each; the default is the first named.
    expect(three.ok && three.env.locales).toEqual({
      enabled: ["en", "nl", "ta"],
      defaultLocale: "ta",
    });
    const dutch = parseEnv({ ...valid, LOCALES: "en,nl", DEFAULT_LOCALE: "nl" });
    expect(dutch.ok && dutch.env.locales.defaultLocale).toBe("nl");
    expect(errorsFor({ ...valid, LOCALES: "en,fr" })).toEqual([
      "LOCALES.1 must be one of the languages it ships: en, nl, ta",
    ]);
    expect(errorsFor({ ...valid, LOCALES: "" })).toEqual([
      "LOCALES must name at least one language",
    ]);
    expect(errorsFor({ ...valid, LOCALES: "en", DEFAULT_LOCALE: "nl" })).toEqual([
      "DEFAULT_LOCALE must be one of LOCALES",
    ]);
  });

  it("calls the product Next-Identity Server unless APP_NAME names it, on one line", () => {
    for (const APP_NAME of [undefined, "", "   "]) {
      const result = parseEnv({ ...valid, APP_NAME });
      expect(result.ok && result.env.appName).toBe("Next-Identity Server");
    }
    const named = parseEnv({ ...valid, APP_NAME: "  Sajan's Org  " });
    expect(named.ok && named.env.appName).toBe("Sajan's Org");

    // It goes into email subjects: a line break could add a header.
    expect(errorsFor({ ...valid, APP_NAME: "Sajan's Org\r\nBcc: someone@example.com" })).toEqual([
      "APP_NAME must be one line, without control characters",
    ]);
    expect(errorsFor({ ...valid, APP_NAME: "x".repeat(51) })).toEqual([
      "APP_NAME must be at most 50 characters",
    ]);
  });

  it("shows the shield unless LOGO_URL is a full URL, and https in production", () => {
    for (const LOGO_URL of [undefined, "", "  "]) {
      const result = parseEnv({ ...valid, LOGO_URL });
      expect(result.ok && result.env.logoUrl).toBeUndefined();
    }
    const set = parseEnv({ ...valid, LOGO_URL: " https://cdn.example.com/logo.svg " });
    expect(set.ok && set.env.logoUrl).toBe("https://cdn.example.com/logo.svg");

    for (const LOGO_URL of [
      "/logo.svg",
      "javascript:alert(1)",
      "https://user:pw@cdn.example.com/x",
    ]) {
      expect(errorsFor({ ...valid, LOGO_URL })).toEqual([
        "LOGO_URL must be a full http(s) URL, such as https://cdn.example.com/logo.svg",
      ]);
    }
    expect(errorsFor({ ...production, LOGO_URL: "http://cdn.example.com/logo.svg" })).toEqual([
      "LOGO_URL must be https in production",
    ]);
  });

  it("puts LOGO_URL in the emails unless it's an SVG, and EMAIL_LOGO_URL over it", () => {
    const emailLogo = (source: Record<string, string>) => {
      const result = parseEnv({ ...valid, ...source });
      return result.ok ? result.env.emailLogoUrl : "refused";
    };
    expect(emailLogo({})).toBeUndefined();
    expect(emailLogo({ LOGO_URL: "https://cdn.example.com/logo.png" })).toBe(
      "https://cdn.example.com/logo.png",
    );
    // Gmail and Outlook don't show SVG: the emails show the name alone.
    expect(emailLogo({ LOGO_URL: "https://cdn.example.com/Logo.SVG" })).toBeUndefined();
    expect(
      emailLogo({
        LOGO_URL: "https://cdn.example.com/logo.svg",
        EMAIL_LOGO_URL: "https://cdn.example.com/logo.png",
      }),
    ).toBe("https://cdn.example.com/logo.png");
    expect(
      emailLogo({
        LOGO_URL: "https://cdn.example.com/a.png",
        EMAIL_LOGO_URL: "https://cdn.example.com/b.png",
      }),
    ).toBe("https://cdn.example.com/b.png");
    // The pages keep the SVG.
    const both = parseEnv({ ...valid, LOGO_URL: "https://cdn.example.com/logo.svg" });
    expect(both.ok && both.env.logoUrl).toBe("https://cdn.example.com/logo.svg");

    expect(errorsFor({ ...valid, EMAIL_LOGO_URL: "https://cdn.example.com/logo.svg" })).toEqual([
      "EMAIL_LOGO_URL must be a PNG, JPEG or GIF: mail apps don't show SVG images",
    ]);
    expect(errorsFor({ ...valid, EMAIL_LOGO_URL: "/logo.png" })).toEqual([
      "EMAIL_LOGO_URL must be a full http(s) URL, such as https://cdn.example.com/logo.png",
    ]);
    expect(errorsFor({ ...production, EMAIL_LOGO_URL: "http://cdn.example.com/logo.png" })).toEqual(
      ["EMAIL_LOGO_URL must be https in production"],
    );
  });

  it("links a privacy policy and terms of service only when they're set, as full URLs", () => {
    const none = parseEnv({ ...valid, PRIVACY_POLICY_URL: "", TERMS_OF_SERVICE_URL: " " });
    expect(none.ok && none.env.legal).toEqual({
      privacyPolicyUrl: undefined,
      termsOfServiceUrl: undefined,
    });
    const set = parseEnv({
      ...valid,
      PRIVACY_POLICY_URL: " https://example.com/privacy ",
      TERMS_OF_SERVICE_URL: "https://example.com/terms",
    });
    expect(set.ok && set.env.legal).toEqual({
      privacyPolicyUrl: "https://example.com/privacy",
      termsOfServiceUrl: "https://example.com/terms",
    });
    const onlyTerms = parseEnv({ ...valid, TERMS_OF_SERVICE_URL: "https://example.com/terms" });
    expect(onlyTerms.ok && onlyTerms.env.legal.privacyPolicyUrl).toBeUndefined();

    for (const url of ["/privacy", "javascript:alert(1)", "https://user:pw@example.com/x"]) {
      expect(errorsFor({ ...valid, PRIVACY_POLICY_URL: url })).toEqual([
        "PRIVACY_POLICY_URL must be a full http(s) URL, such as https://example.com/privacy",
      ]);
      expect(errorsFor({ ...valid, TERMS_OF_SERVICE_URL: url })).toEqual([
        "TERMS_OF_SERVICE_URL must be a full http(s) URL, such as https://example.com/terms",
      ]);
    }
    expect(
      errorsFor({
        ...production,
        PRIVACY_POLICY_URL: "http://example.com/privacy",
        TERMS_OF_SERVICE_URL: "http://example.com/terms",
      }),
    ).toEqual([
      "PRIVACY_POLICY_URL must be https in production",
      "TERMS_OF_SERVICE_URL must be https in production",
    ]);
  });
});
