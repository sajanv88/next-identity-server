// Builds the package twice from one source: dist/esm (ES modules) and dist/cjs (CommonJS),
// each with its own copy of the type declarations, so `import` and `require` both get types
// that describe the format they load. Every file is compiled on its own, not bundled: the
// entry points share one copy of the core, so an IdpError from one is an IdpError in another.
//
// Each build works in a folder of its own and replaces dist only at the end, because the
// examples' dev scripts and the test run can build the package at the same moment.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { build } from "esbuild";

const root = join(import.meta.dirname, "..");
const src = join(root, "src");
const dist = join(root, "dist");

async function sources(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((entry) => !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

async function replaceDist(built: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await rm(dist, { recursive: true, force: true, maxRetries: 5 });
    try {
      await rename(built, dist);
      return;
    } catch (error) {
      if (attempt === 5) throw error;
    }
  }
}

const cache = join(root, "node_modules", ".cache");
await mkdir(cache, { recursive: true });
const work = await mkdtemp(join(cache, "nextidp-build-"));
const types = join(work, "types");
const out = join(work, "dist");

try {
  // Declarations first: tsc checks the code as it goes.
  execFileSync("tsc", ["-p", "tsconfig.build.json", "--outDir", types], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  const entryPoints = await sources(src);
  for (const format of ["esm", "cjs"] as const) {
    const outdir = join(out, format);
    await build({
      entryPoints,
      outdir,
      outbase: src,
      format,
      platform: "node",
      target: "node24",
      bundle: false,
      logLevel: "warning",
    });
    // The folder's own module type: .js files under dist/cjs are CommonJS, and so are the
    // declarations beside them.
    await writeFile(
      join(outdir, "package.json"),
      `${JSON.stringify({ type: format === "esm" ? "module" : "commonjs" })}\n`,
    );
    await cp(types, outdir, { recursive: true });
  }
  await replaceDist(out);

  console.warn(
    `nextidp: built ${entryPoints.length} modules into ${relative(root, dist)}/{esm,cjs}`,
  );
} finally {
  await rm(work, { recursive: true, force: true });
}
