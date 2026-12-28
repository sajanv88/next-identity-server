// `pnpm db:seed`: a local admin and the example client's registration, in the database in
// DATABASE_URL. Local databases only: it refuses NODE_ENV=production and never runs in CI or
// the cluster. Bundled to dist/seed.mjs by esbuild and run with the repo root .env.
import { db } from "@repo/db";
import { createAuth } from "@/shared/auth/auth-config";
import { PASSWORD_MIN_LENGTH } from "@/shared/auth/constants";
import { parseEnv } from "@/shared/config/env-schema";
import { parseProvisionFile, provision } from "./provision-core";
import {
  EXAMPLE_MCP_SCOPE,
  exampleManagementClient,
  exampleMcpClient,
  exampleMcpResources,
  exampleWebClient,
  SeedError,
  seed,
} from "./seed-core";

const say = (line: string) => process.stdout.write(`${line}\n`);

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new SeedError("The seed is for local databases only, and NODE_ENV is production.");
  }
  // A local script: development unless NODE_ENV says otherwise (the server's own default is
  // production; an explicit production was refused above).
  const parsed = parseEnv({ ...process.env, NODE_ENV: process.env.NODE_ENV ?? "development" });
  if (!parsed.ok) throw new SeedError(`Invalid environment:\n  - ${parsed.errors.join("\n  - ")}`);

  const password = process.env.SEED_ADMIN_PASSWORD ?? "";
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new SeedError(
      `Set SEED_ADMIN_PASSWORD in .env (at least ${PASSWORD_MIN_LENGTH} characters).`,
    );
  }
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase() || "admin@localtest.me";
  const appUrl = process.env.EXAMPLE_APP_URL?.trim() || "http://app.localtest.me:3001";
  const redirectUri = `${new URL(appUrl).origin}/oidc/callback`;
  // The example's home page: where it comes back to after signing out here too.
  const postLogoutRedirectUri = `${new URL(appUrl).origin}/`;

  // No emails from the seed: the admin is confirmed directly.
  const auth = createAuth({ env: parsed.env, database: db, sendEmail: () => undefined });
  const result = await seed(auth, db, {
    admin: { email, password, name: "Admin" },
    client: { name: "Example app", redirectUri, postLogoutRedirectUri },
  });

  say(`Admin ${result.admin.email}: ${result.admin.status} (verified, role admin).`);
  say(
    `Example app client: ${result.client.status}. Redirect URI ${redirectUri}, after sign-out ${postLogoutRedirectUri}`,
  );
  say(`For apps/example-client, put this in .env:\n  EXAMPLE_CLIENT_ID=${result.client.clientId}`);

  // apps/example-py, apps/example-dotnet and apps/example-go's two: confidential clients,
  // provisioned like a deployment's.
  const exampleApps = [
    {
      name: "Example Python app",
      app: "apps/example-py",
      prefix: "EXAMPLE_PY",
      origin: process.env.EXAMPLE_PY_URL?.trim() || "http://py.localtest.me:3005",
    },
    {
      name: "Example .NET app",
      app: "apps/example-dotnet",
      prefix: "EXAMPLE_DOTNET",
      origin: process.env.EXAMPLE_DOTNET_URL?.trim() || "http://dotnet.localtest.me:3008",
    },
    {
      name: "Example Go app (chi)",
      app: "apps/example-go",
      prefix: "EXAMPLE_GO",
      origin: process.env.EXAMPLE_GO_URL?.trim() || "http://go.localtest.me:3006",
    },
    {
      name: "Example Go app (Fiber)",
      app: "apps/example-go",
      prefix: "EXAMPLE_FIBER",
      origin: process.env.EXAMPLE_FIBER_URL?.trim() || "http://fiber.localtest.me:3007",
    },
  ];
  for (const example of exampleApps) {
    const [client] = await provision(auth, db, {
      adminEmail: email,
      file: parseProvisionFile({ clients: [exampleWebClient(example.name, example.origin)] }),
      oauth: parsed.env.oauth,
    });
    if (!client) continue;
    say(`${example.name} client: ${client.status}.`);
    say(
      client.clientSecret
        ? `For ${example.app}, put this in .env (the secret is shown only now):
  ${example.prefix}_CLIENT_ID=${client.clientId}
  ${example.prefix}_CLIENT_SECRET=${client.clientSecret}`
        : `For ${example.app}: ${example.prefix}_CLIENT_ID=${client.clientId}, with the secret printed when it was created (delete the client on /admin/clients and run the seed again for a new one).`,
    );
  }

  // A service that manages accounts, when the management API is on (the E2E suite plays it).
  const { managementResource, organizationApi } = parsed.env.oauth;
  if (managementResource) {
    const [operatorConsole] = await provision(auth, db, {
      adminEmail: email,
      file: parseProvisionFile({
        clients: [
          exampleManagementClient(managementResource, organizationApi, Boolean(parsed.env.scim)),
        ],
      }),
      oauth: parsed.env.oauth,
    });
    if (operatorConsole) {
      say(`Example operator console (management API): ${operatorConsole.status}.`);
      say(
        operatorConsole.clientSecret
          ? `For a service calling the management API (the secret is shown only now):
  EXAMPLE_MANAGEMENT_CLIENT_ID=${operatorConsole.clientId}
  EXAMPLE_MANAGEMENT_CLIENT_SECRET=${operatorConsole.clientSecret}`
          : `For a service calling the management API: EXAMPLE_MANAGEMENT_CLIENT_ID=${operatorConsole.clientId}, with the secret printed when it was created (delete the client on /admin/clients and run the seed again for a new one).`,
      );
    }
  } else {
    say(
      "Example operator console: skipped. To try the management API, set MANAGEMENT_API=true and run the seed again.",
    );
  }

  // apps/example-mcp, when this server has its APIs: its own client, to exchange tokens with.
  const mcpOrigin = process.env.EXAMPLE_MCP_URL?.trim() || "http://mcp.localtest.me:3004";
  const { mcp, orders } = exampleMcpResources(mcpOrigin);
  const { oauth } = parsed.env;
  if (
    !oauth.mcpResources.includes(mcp) ||
    !oauth.resources.includes(orders) ||
    !oauth.apiScopes.includes(EXAMPLE_MCP_SCOPE)
  ) {
    say(
      `Example MCP server: skipped. To try apps/example-mcp, put this in .env and run the seed again:
  OAUTH_RESOURCES=${mcp} mcp, ${orders}
  OAUTH_API_SCOPES=${EXAMPLE_MCP_SCOPE}
  CLIENT_REGISTRATION=open`,
    );
    return;
  }
  const [client] = await provision(auth, db, {
    adminEmail: email,
    file: parseProvisionFile({ clients: [exampleMcpClient(mcpOrigin)] }),
    oauth,
  });
  if (!client) return;
  say(`Example MCP server client: ${client.status}.`);
  say(
    client.clientSecret
      ? `For apps/example-mcp, put this in .env (the secret is shown only now):
  EXAMPLE_MCP_CLIENT_ID=${client.clientId}
  EXAMPLE_MCP_CLIENT_SECRET=${client.clientSecret}`
      : `For apps/example-mcp: EXAMPLE_MCP_CLIENT_ID=${client.clientId}, with the secret printed when it was created (delete the client on /admin/clients and run the seed again for a new one).`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof SeedError ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
