import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The suite runs against the two apps' dev servers, configured like local development: the
// repo root .env locally (as the apps read it), the workflow's env in CI. Variables already
// in the environment win, here and in the apps.
const rootEnv = join(import.meta.dirname, "..", "..", "..", ".env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const origin = (value: string | undefined, fallback: string) =>
  new URL(value?.trim() || fallback).origin;

/** The auth server, also the OIDC issuer. */
export const AUTH_URL = origin(process.env.BETTER_AUTH_URL, "http://auth.localtest.me:3000");

/** The example app: the relying party on a sibling subdomain. */
export const APP_URL = origin(process.env.EXAMPLE_APP_URL, "http://app.localtest.me:3001");

/** The example MCP server (apps/example-mcp), with the orders API its tool calls. */
export const MCP_URL = origin(process.env.EXAMPLE_MCP_URL, "http://mcp.localtest.me:3004");

/** The example Python app (apps/example-py): FastAPI, signing people in through nextidp-py. */
export const PY_URL = origin(process.env.EXAMPLE_PY_URL, "http://py.localtest.me:3005");

/** Whether the example Python app has its client (`pnpm db:seed` prints it). */
export const PY_READY = Boolean(
  process.env.EXAMPLE_PY_CLIENT_ID?.trim() && process.env.EXAMPLE_PY_CLIENT_SECRET?.trim(),
);

/** The example .NET app (apps/example-dotnet): ASP.NET Core, signing people in through nextidp for .NET. */
export const DOTNET_URL = origin(process.env.EXAMPLE_DOTNET_URL, "http://dotnet.localtest.me:3008");

/** Whether the example .NET app has its client (`pnpm db:seed` prints it). */
export const DOTNET_READY = Boolean(
  process.env.EXAMPLE_DOTNET_CLIENT_ID?.trim() && process.env.EXAMPLE_DOTNET_CLIENT_SECRET?.trim(),
);

/** Whether a service has a client for the management API (`pnpm db:seed` prints it). */
export const MANAGEMENT_READY = Boolean(
  process.env.EXAMPLE_MANAGEMENT_CLIENT_ID?.trim() &&
    process.env.EXAMPLE_MANAGEMENT_CLIENT_SECRET?.trim(),
);

/** Whether that service is also the platform's, on the organization API (ORGANIZATION_API=true). */
export const ORGANIZATIONS_READY =
  MANAGEMENT_READY && process.env.ORGANIZATION_API?.trim() === "true";

/** Whether organizations can connect their directories (SCIM=true): 20-directory-sync.feature. */
export const DIRECTORY_READY = ORGANIZATIONS_READY && process.env.SCIM?.trim() === "true";

/** Whether the auth server signs people in with passkeys (PASSKEYS=true): 18-passkeys.feature. */
export const PASSKEYS_READY = process.env.PASSKEYS?.trim() === "true";

/** Whether a browser keeps several accounts (ACCOUNT_PICKER=true): 21-account-picker.feature. */
export const ACCOUNT_PICKER_READY = process.env.ACCOUNT_PICKER?.trim() === "true";

/**
 * Where the server wrapper (scripts/serve.ts) writes each app's output. Outside the repo: the
 * dev servers watch the whole workspace, so a log inside it changes with every request, and on
 * macOS each change reloads the open page, which logs another request, and so on.
 * E2E_OUTPUT_DIR overrides it (CI sets it, to upload the logs when a run fails).
 */
export const OUTPUT_DIR = process.env.E2E_OUTPUT_DIR?.trim() || join(tmpdir(), "auth-server-e2e");

/**
 * Keycloak's realm, playing the companies' identity providers (11-sso.feature): e2e.yaml starts
 * it from keycloak/sso-e2e-realm.json, at http://localhost:8080/realms/sso-e2e.
 */
export const SSO_IDP_URL = process.env.SSO_IDP_URL?.trim() ?? "";

/** The admin `pnpm db:seed` creates. Only the OIDC client scenarios need it. */
export function adminCredentials(): { email: string; password: string } {
  const password = process.env.SEED_ADMIN_PASSWORD ?? "";
  if (!password) {
    throw new Error("Set SEED_ADMIN_PASSWORD (and run `pnpm db:seed`) for the admin scenarios.");
  }
  return {
    email: process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase() || "admin@localtest.me",
    password,
  };
}
