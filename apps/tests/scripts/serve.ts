// Starts one app's dev server for the suite (Playwright's webServer runs this), and copies
// everything it prints to <E2E_OUTPUT_DIR>/<app>.log (the config passes OUTPUT_DIR from
// support/env.ts). With EMAIL_PROVIDER=console the auth server prints each email there as a
// JSON line, and the steps read the links from it.
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";

const APPS = [
  "auth-server",
  "example-client",
  "example-mcp",
  "example-py",
  "example-dotnet",
] as const;
type App = (typeof APPS)[number];

const app = process.argv[2];
if (!APPS.includes(app as App)) {
  process.stderr.write(`Usage: node scripts/serve.ts <${APPS.join("|")}>\n`);
  process.exit(2);
}

const outputDir = process.env.E2E_OUTPUT_DIR;
if (!outputDir) {
  process.stderr.write("E2E_OUTPUT_DIR is not set: run the suite through Playwright.\n");
  process.exit(2);
}
mkdirSync(outputDir, { recursive: true });
const log = createWriteStream(join(outputDir, `${app}.log`), { flags: "w" });

// example-mcp without its `dev`, which builds nextidp first: Playwright starts the servers one
// after another, so example-client's `dev` has just built it, and a second build would empty
// nextidp's dist under the running example-client ("Can't resolve 'nextidp/next'").
const script = app === "example-mcp" ? "start" : "dev";

// The Python app runs under uv, on 127.0.0.1 (its back-channel logout URI) at EXAMPLE_PY_URL's
// port, checked to be a number.
const pyPort = new URL(process.env.EXAMPLE_PY_URL?.trim() || "http://py.localtest.me:3005").port;
if (app === "example-py" && !/^\d+$/.test(pyPort)) {
  process.stderr.write("EXAMPLE_PY_URL needs a port, like http://py.localtest.me:3005.\n");
  process.exit(2);
}
// The .NET app runs under `dotnet run` (its launch profile: Development), on 127.0.0.1 at
// EXAMPLE_DOTNET_URL's port, checked to be a number.
const dotnetPort = new URL(
  process.env.EXAMPLE_DOTNET_URL?.trim() || "http://dotnet.localtest.me:3008",
).port;
if (app === "example-dotnet" && !/^\d+$/.test(dotnetPort)) {
  process.stderr.write("EXAMPLE_DOTNET_URL needs a port, like http://dotnet.localtest.me:3008.\n");
  process.exit(2);
}
const commands: Partial<Record<App, string>> = {
  "example-py": `uv run --project apps/example-py --locked uvicorn app:app --app-dir apps/example-py --host 127.0.0.1 --port ${pyPort}`,
  "example-dotnet": `dotnet run --project apps/example-dotnet --urls http://127.0.0.1:${dotnetPort}`,
};
const command = commands[app as App] ?? `pnpm --filter ${app} ${script}`;

// One command string: `app`, `script` and the port are fixed or checked above.
const child = spawn(command, {
  cwd: join(import.meta.dirname, "..", "..", ".."),
  shell: true,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(log, { end: false });
child.stderr.on("data", (chunk: Buffer) => {
  log.write(chunk);
  process.stderr.write(chunk);
});
child.on("exit", (code) => {
  log.end();
  process.exit(code ?? 1);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
