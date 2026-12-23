// The server bundle resolves startup's ./roles directory beside dist/index.js.
// Dynamic imports are not discoverable by esbuild, so package validated JS roles explicitly.
import { build } from "esbuild";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const source = resolve("server/workforce/catalogue/roles");
const dist = resolve("dist");
const files = (await readdir(source, { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") && !entry.name.startsWith("_"))
  .map(entry => join(source, entry.name)).sort();
if (!files.length) throw new Error("No workforce roles found to package");
await mkdir(dist, { recursive: true });
const scratch = await mkdtemp(join(dist, ".catalogue-"));
try {
  const roles = join(scratch, "roles");
  const verify = join(scratch, "verify.mjs");
  await build({ entryPoints: files, outdir: roles, bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "error" });
  await build({ entryPoints: ["server/workforce/catalogue/loader.ts"], outfile: verify, bundle: true, platform: "node", format: "esm", target: "node22", packages: "external", logLevel: "error" });
  const { loadRoleCatalogue } = await import(pathToFileURL(verify).href);
  const registry = await loadRoleCatalogue(roles);
  if (registry.size !== files.length) throw new Error("Packaged role catalogue count differs from source");
  // Replace stale/manual files only after all compiled roles and handoffs validate.
  await rm(join(dist, "roles"), { recursive: true, force: true });
  await rename(roles, join(dist, "roles"));
  console.log(`Packaged and validated ${registry.size} workforce roles in dist/roles`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
