// `pnpm shots`: the guide's screenshots, from the production image behind TLS, on a database of
// their own, written into apps/landing/src/content/docs. See README.md.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import sharp from "sharp";
import {
  type Capture,
  CRM_RESOURCE,
  captureAdmin,
  captureDirectory,
  captureManagement,
  captureMcp,
  capturePlain,
  captureSocial,
  captureSso,
  captureWebhooks,
  MCP_RESOURCE,
} from "./capture.ts";

const { values: options } = parseArgs({
  options: {
    image: { type: "string", default: "auth-server:shots" },
    build: { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    only: { type: "string" },
  },
});

const say = (line: string) => process.stdout.write(`${line}\n`);

const here = import.meta.dirname;
const repo = resolve(here, "../..");
const work = join(here, ".work");
const out = join(here, "out");
const docs = join(repo, "apps/landing/src/content/docs");

const AUTH = "https://auth.localtest.me:8443";
const NETWORK = "screenshots";
const PROXY_IP = "172.31.250.10";
// Below the range Windows reserves for Hyper-V in blocks that change with each start.
const DB_PORT = "15433";
/** compose.yaml's Postgres, by the same digest. */
const POSTGRES =
  "postgres:17.11-alpine3.24@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24";
const CONTAINERS = ["auth", "proxy", "smtp", "db"].map((name) => `screenshots-${name}`);
const APP_NAME = "Sajan's Org";
/** TRUSTED_ORIGINS for the admin area's shots: the trusted origins screen lists them, locked. */
const DEPLOYMENT_ORIGINS = "https://app.localtest.me,https://crm.localtest.me";

/** Which server setup takes which shots. */
const SETUPS = {
  plain: [
    "sign-in",
    "admin-clients",
    "new-client",
    "client-secret",
    "new-service",
    "sessions",
    "admin-user",
    "admin-activity",
    "client-page",
    "consent",
    "email",
  ],
  social: ["social-sign-in"],
  mcp: ["registration-token", "mcp-consent", "mcp-clients"],
  management: [
    "admin-requests",
    "admin-request-approve",
    "admin-request-deny",
    "admin-requests-decided",
  ],
  sso: ["new-sso-provider", "sso-provider", "sso-provider-saml", "admin-sso", "sso-sign-in"],
  admin: ["add-origin", "admin-origins", "admin-overview", "admin-languages"],
  directory: ["directory-token", "admin-organizations"],
  webhooks: ["admin-webhooks", "add-webhook", "webhook-page"],
} as const;
/** The rest are PNG. */
const WEBP = new Set(["sign-in", "consent", "social-sign-in", "mcp-consent", "sso-sign-in"]);

const only = options.only ? new Set(options.only.split(",").map((s) => s.trim())) : undefined;
const wanted = (setup: keyof typeof SETUPS) =>
  !only || SETUPS[setup].some((name) => only.has(name));

/**
 * Runs a command, quietly unless it fails. pnpm is pnpm.cmd on Windows, which only a shell
 * runs: there it goes as one command line, each argument quoted (they're this file's own).
 */
function sh(
  command: string,
  args: string[],
  extra: { env?: Record<string, string>; input?: string; cwd?: string; loud?: boolean } = {},
): string {
  const viaShell = command === "pnpm" && process.platform === "win32";
  const options = {
    cwd: extra.cwd ?? repo,
    env: { ...process.env, ...extra.env },
    input: extra.input,
    encoding: "utf8" as const,
    stdio: extra.loud ? ("inherit" as const) : ("pipe" as const),
  };
  const result = viaShell
    ? spawnSync([command, ...args.map((arg) => `"${arg}"`)].join(" "), { ...options, shell: true })
    : spawnSync(command, args, options);
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} failed:\n${result.stderr ?? ""}${result.stdout ?? ""}`);
  }
  return result.stdout ?? "";
}

const docker = (...args: string[]) => sh("docker", args);

function teardown(): void {
  for (const name of CONTAINERS) spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  spawnSync("docker", ["network", "rm", NETWORK], { stdio: "ignore" });
}

/** OPENSSL, else on Windows the one Git for Windows brings, else whatever is on the PATH. */
function opensslCommand(): string {
  if (process.env.OPENSSL) return process.env.OPENSSL;
  const git = "C:\\Program Files\\Git\\usr\\bin\\openssl.exe";
  return process.platform === "win32" && existsSync(git) ? git : "openssl";
}

/** A CA of the run's own, and one certificate from it for the proxy and the SMTP sink. */
function certificates(): void {
  const command = opensslCommand();
  const openssl = (...args: string[]) =>
    sh(command, args, { cwd: work, env: { MSYS_NO_PATHCONV: "1" } });
  openssl(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "2",
    "-subj",
    "/CN=Screenshots CA",
  );
  openssl(
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "server.key",
    "-out",
    "server.csr",
    "-subj",
    "/CN=auth.localtest.me",
  );
  writeFileSync(
    join(work, "san.ext"),
    "subjectAltName=DNS:auth.localtest.me,DNS:smtp-sink\nextendedKeyUsage=serverAuth\n",
  );
  openssl(
    "x509",
    "-req",
    "-in",
    "server.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "server.pem",
    "-days",
    "2",
    "-extfile",
    "san.ext",
  );
}

/**
 * Globex's SAML identity provider's metadata, with a certificate made for the run: what an
 * admin pastes from Okta, Entra ID or Keycloak. It asks for signed requests, as Keycloak does.
 */
function globexMetadata(): string {
  const command = opensslCommand();
  sh(
    command,
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "globex.key",
      "-out",
      "globex.pem",
      "-days",
      "365",
      "-subj",
      "/CN=login.globex.com",
    ],
    { cwd: work, env: { MSYS_NO_PATHCONV: "1" } },
  );
  const certificate = readFileSync(join(work, "globex.pem"), "utf8")
    .replace(/-----[A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  return [
    '<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="https://login.globex.com/saml">',
    '<IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">',
    `<KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></KeyDescriptor>`,
    "<NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</NameIDFormat>",
    '<SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://login.globex.com/saml/sso"/>',
    "</IDPSSODescriptor>",
    "</EntityDescriptor>",
  ].join("");
}

async function main(): Promise<void> {
  rmSync(work, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(work, "mail"), { recursive: true });
  mkdirSync(out, { recursive: true });

  const image = options.image;
  if (
    options.build ||
    spawnSync("docker", ["image", "inspect", image], { stdio: "ignore" }).status !== 0
  ) {
    say(`Building ${image} from apps/auth-server/Dockerfile…`);
    sh("docker", ["build", "-f", "apps/auth-server/Dockerfile", "-t", image, "."], { loud: true });
  }
  certificates();

  // Made for this run, never shown, gone with its database.
  const secret = randomBytes(32).toString("base64");
  const admin = { email: "admin@localtest.me", password: randomBytes(18).toString("base64url") };
  // For --keep, to sign in to what's left running. .work is gitignored and removed otherwise.
  writeFileSync(join(work, "admin-password.txt"), admin.password);

  teardown();
  docker("network", "create", "--subnet", "172.31.250.0/24", NETWORK);
  docker(
    "run",
    "-d",
    "--name",
    "screenshots-db",
    "--network",
    NETWORK,
    "--network-alias",
    "db",
    "-p",
    `127.0.0.1:${DB_PORT}:5432`,
    "-e",
    "POSTGRES_USER=shots",
    "-e",
    "POSTGRES_PASSWORD=shots",
    "-e",
    "POSTGRES_DB=shots",
    POSTGRES,
  );
  for (let i = 0; ; i++) {
    const ready = spawnSync(
      "docker",
      ["exec", "screenshots-db", "pg_isready", "-U", "shots", "-d", "shots"],
      { stdio: "ignore" },
    );
    if (ready.status === 0) break;
    if (i > 60) throw new Error("Postgres didn't start.");
    await sleep(1000);
  }
  // pg_isready answers before the first start's restart; give it a moment.
  await sleep(2000);

  // The repo's own scripts, from here, against that database. These win over the repo's .env.
  const settings = (
    resources: string,
    registration: string,
    managementApi = "false",
  ): Record<string, string> => ({
    DATABASE_URL: `postgres://shots:shots@127.0.0.1:${DB_PORT}/shots`,
    BETTER_AUTH_SECRET: secret,
    BETTER_AUTH_URL: AUTH,
    EXAMPLE_APP_URL: "https://app.localtest.me",
    APP_NAME,
    OAUTH_RESOURCES: resources,
    OAUTH_API_SCOPES: "crm",
    CLIENT_REGISTRATION: registration,
    MANAGEMENT_API: managementApi,
    // Set here, so one in the repo's .env can't ask for the API without the management API.
    ORGANIZATION_API: "false",
    MCP_CLIENT_HOSTS: "",
    SEED_ADMIN_EMAIL: admin.email,
    SEED_ADMIN_PASSWORD: admin.password,
    PROVISION_ADMIN_EMAIL: admin.email,
  });
  const plain = settings(CRM_RESOURCE, "off");
  const mcp = settings(`${MCP_RESOURCE} mcp, ${CRM_RESOURCE}`, "token");
  const management = settings(CRM_RESOURCE, "off", "true");
  say("Preparing the database…");
  sh("pnpm", ["db:migrate"], { env: plain });
  sh("pnpm", ["db:seed"], { env: plain });
  sh("pnpm", ["clients:provision", join(here, "data/clients.json")], { env: plain });
  /** Runs one of data/'s SQL files against the throwaway database. */
  const psql = (file: string) =>
    sh(
      "docker",
      [
        "exec",
        "-i",
        "screenshots-db",
        "psql",
        "-q",
        "-U",
        "shots",
        "-d",
        "shots",
        "-v",
        "ON_ERROR_STOP=1",
      ],
      { input: readFileSync(join(here, "data", file), "utf8") },
    );
  psql("people.sql");
  psql("activity.sql");
  const crmClientId = docker(
    "exec",
    "screenshots-db",
    "psql",
    "-tA",
    "-U",
    "shots",
    "-d",
    "shots",
    "-c",
    `select client_id from oauth_clients where name = 'Sajan''s Org CRM'`,
  ).trim();

  const mount = `${work}:/work`;
  docker(
    "run",
    "-d",
    "--name",
    "screenshots-smtp",
    "--network",
    NETWORK,
    "--network-alias",
    "smtp-sink",
    "--user",
    "root",
    "-v",
    mount,
    "-v",
    `${join(here, "server")}:/server:ro`,
    "--entrypoint",
    "node",
    image,
    "/server/smtp-sink.mjs",
  );
  docker(
    "run",
    "-d",
    "--name",
    "screenshots-proxy",
    "--network",
    NETWORK,
    "--ip",
    PROXY_IP,
    "-p",
    "127.0.0.1:8443:8443",
    "-v",
    `${mount}:ro`,
    "-v",
    `${join(here, "server")}:/server:ro`,
    "--entrypoint",
    "node",
    image,
    "/server/https-proxy.mjs",
  );

  /** (Re)starts the auth server with these settings, and waits until it answers. */
  async function startAuth(extra: Record<string, string>): Promise<void> {
    spawnSync("docker", ["rm", "-f", "screenshots-auth"], { stdio: "ignore" });
    const env = {
      DATABASE_URL: "postgres://shots:shots@db:5432/shots",
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: AUTH,
      TRUSTED_PROXIES: PROXY_IP,
      EMAIL_PROVIDER: "smtp",
      EMAIL_FROM: `${APP_NAME} <no-reply@localtest.me>`,
      SMTP_HOST: "smtp-sink",
      SMTP_PORT: "465",
      SMTP_USER: "shots",
      SMTP_PASSWORD: "shots",
      NODE_EXTRA_CA_CERTS: "/work/ca.pem",
      APP_NAME,
      OAUTH_RESOURCES: CRM_RESOURCE,
      OAUTH_API_SCOPES: "crm",
      ...extra,
    };
    // A docker env file takes each value as written, quotes and all.
    const file = join(work, "auth.env");
    writeFileSync(
      file,
      Object.entries(env)
        .map(([key, value]) => `${key}=${value}`)
        .join("\n"),
    );
    docker(
      "run",
      "-d",
      "--name",
      "screenshots-auth",
      "--network",
      NETWORK,
      "--network-alias",
      "auth",
      "--env-file",
      file,
      "-v",
      `${mount}:ro`,
      image,
    );
    const ca = readFileSync(join(work, "ca.pem"));
    for (let i = 0; i < 90; i++) {
      const status = await new Promise<number>((done) => {
        https
          .get(`${AUTH}/api/health`, { ca }, (answer) => {
            answer.resume();
            done(answer.statusCode ?? 0);
          })
          .on("error", () => done(0));
      });
      if (status === 200) return;
      await sleep(1000);
    }
    throw new Error(`The auth server didn't start:\n${docker("logs", "screenshots-auth")}`);
  }

  /** Each setup's own data, loaded at most once: the admin area's shots count them all. */
  const once = (load: () => void) => {
    let done = false;
    return () => {
      if (!done) load();
      done = true;
    };
  };
  const managementData = once(() => {
    sh("pnpm", ["clients:provision", join(here, "data/management-clients.json")], {
      env: management,
    });
    psql("management-requests.sql");
  });
  const ssoData = once(() => psql("sso-providers.sql"));
  const directoryData = once(() => psql("directory.sql"));
  const webhooksData = once(() => psql("webhooks.sql"));

  const browser = await chromium.launch();
  const capture: Capture = {
    browser,
    auth: AUTH,
    admin,
    out,
    mail: join(work, "mail"),
    crmClientId,
    only,
  };
  try {
    if (wanted("plain")) {
      say("Without social sign-in or MCP:");
      await startAuth({});
      await capturePlain(capture);
    }
    if (wanted("social")) {
      say("With social sign-in:");
      await startAuth({
        GOOGLE_CLIENT_ID: "placeholder.apps.googleusercontent.com",
        GOOGLE_CLIENT_SECRET: "placeholder",
        MICROSOFT_CLIENT_ID: "00000000-0000-0000-0000-000000000000",
        MICROSOFT_CLIENT_SECRET: "placeholder",
        GITHUB_CLIENT_ID: "placeholder",
        GITHUB_CLIENT_SECRET: "placeholder",
      });
      await captureSocial(capture);
    }
    if (wanted("mcp")) {
      say("With an MCP server and registration tokens:");
      sh("pnpm", ["clients:provision", join(here, "data/mcp-clients.json")], { env: mcp });
      await startAuth({
        OAUTH_RESOURCES: mcp.OAUTH_RESOURCES ?? "",
        CLIENT_REGISTRATION: "token",
      });
      await captureMcp(capture);
    }
    if (wanted("management")) {
      say("With the management API, and a service's requests waiting:");
      managementData();
      await startAuth({ MANAGEMENT_API: "true" });
      await captureManagement(capture);
    }
    if (wanted("sso")) {
      say("With companies signing their people in (single sign-on):");
      ssoData();
      await startAuth({});
      await captureSso({ ...capture, samlMetadata: globexMetadata() });
    }
    if (wanted("admin")) {
      say("The admin area, with two origins from the deployment:");
      // Its own data too, for --only: the cards count every part.
      managementData();
      ssoData();
      await startAuth({
        MANAGEMENT_API: "true",
        TRUSTED_ORIGINS: DEPLOYMENT_ORIGINS,
        LOCALES: "en,nl,ta",
      });
      await captureAdmin(capture);
    }
    if (wanted("directory")) {
      say("With directory sync (SCIM) for organizations:");
      directoryData();
      await startAuth({
        MANAGEMENT_API: "true",
        ORGANIZATION_API: "true",
        SCIM: "true",
        SCIM_TOKEN_SECRET: randomBytes(32).toString("base64"),
      });
      await captureDirectory(capture);
    }
    if (wanted("webhooks")) {
      say("With webhooks on, and one for the billing console:");
      managementData();
      webhooksData();
      await startAuth({ MANAGEMENT_API: "true" });
      await captureWebhooks(capture);
    }
  } finally {
    await browser.close();
  }

  say("Into apps/landing/src/content/docs:");
  for (const file of readdirSync(out).filter((name) => name.endsWith(".png"))) {
    const name = file.slice(0, -4);
    const image = sharp(join(out, file));
    const target = join(docs, WEBP.has(name) ? `${name}.webp` : file);
    const info = WEBP.has(name)
      ? await image.webp({ quality: 86 }).toFile(target)
      : await image.png({ compressionLevel: 9, palette: true, quality: 95 }).toFile(target);
    say(`  ${target.slice(repo.length + 1)}  ${info.width}×${info.height}`);
  }
}

try {
  await main();
} finally {
  if (options.keep) {
    say(
      `Left running: ${AUTH}, admin@localtest.me with the password in .work/admin-password.txt (docker rm -f ${CONTAINERS.join(" ")} when done).`,
    );
  } else {
    teardown();
    rmSync(work, { recursive: true, force: true });
  }
}
