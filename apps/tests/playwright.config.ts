import { defineConfig, devices } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";
import {
  APP_URL,
  AUTH_URL,
  DOTNET_READY,
  DOTNET_URL,
  MCP_URL,
  OUTPUT_DIR,
  PY_READY,
  PY_URL,
} from "./support/env";

const ci = Boolean(process.env.CI);

const PASSKEY_FEATURES = /18-passkeys\.feature/;

// `bddgen` turns the features into Playwright tests in .features-gen/ before every run.
const testDir = defineBddConfig({
  features: "features/*.feature",
  steps: "steps/*.ts",
});

// The apps run as `next dev` (the example MCP server as plain `node`), the way they run locally:
// the auth server refuses the console email provider and http:// URLs in production, and the
// suite reads the emails it prints. They start in this order, one after another (serve.ts
// relies on it: example-client's `dev` builds nextidp for example-mcp too).
const server = (
  app: "auth-server" | "example-client" | "example-mcp" | "example-py" | "example-dotnet",
  url: string,
) => ({
  command: `node scripts/serve.ts ${app}`,
  url: `${url}/api/health`,
  // Always our own servers: the steps read the emails from the output they write.
  reuseExistingServer: false,
  timeout: 180_000,
  env: { EMAIL_PROVIDER: "console", NEXT_TELEMETRY_DISABLED: "1", E2E_OUTPUT_DIR: OUTPUT_DIR },
});

export default defineConfig({
  testDir,
  outputDir: "test-results",
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: ci ? 2 : 3,
  // Dev servers compile each route on first use, so allow for slow first requests.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: ci
    ? [["github"], ["list"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  globalSetup: "./support/warm-up.ts",
  use: {
    baseURL: AUTH_URL,
    navigationTimeout: 60_000,
    actionTimeout: 20_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", testIgnore: PASSKEY_FEATURES, use: { ...devices["Desktop Chrome"] } },
    {
      // WebAuthn needs a secure context: https, or this plain-http origin marked as one. Only full
      // Chromium honours the flag; the headless shell the other project runs ignores it.
      name: "passkeys",
      testMatch: PASSKEY_FEATURES,
      use: {
        ...devices["Desktop Chrome"],
        channel: "chromium",
        launchOptions: { args: [`--unsafely-treat-insecure-origin-as-secure=${AUTH_URL}`] },
      },
    },
  ],
  webServer: [
    server("auth-server", AUTH_URL),
    server("example-client", APP_URL),
    server("example-mcp", MCP_URL),
    // The Python app (uv) only once `pnpm db:seed` made its client: 09-python.feature skips without.
    ...(PY_READY ? [server("example-py", PY_URL)] : []),
    // The .NET app (dotnet) the same way: 15-dotnet.feature skips without its client.
    ...(DOTNET_READY ? [server("example-dotnet", DOTNET_URL)] : []),
  ],
});
