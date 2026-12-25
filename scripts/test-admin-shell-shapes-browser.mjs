// Run from the repository root after npm ci: node scripts/test-admin-shell-shapes-browser.mjs
// Set CHROMIUM_BIN for a non-default Chromium executable.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";

const dir = await mkdtemp(join(tmpdir(), "titan-admin-shell-shapes-browser-"));
try {
  await build({
    entryPoints: ["tests/fixtures/admin-shell-shapes-browser/shell.tsx"],
    platform: "browser",
    bundle: true,
    target: "chrome120",
    outfile: join(dir, "shell.js"),
    define: { "process.env.NODE_ENV": '"development"', "import.meta.env": "{}" },
    logLevel: "error",
  });
  const page = join(dir, "index.html");
  await writeFile(page, '<!doctype html><meta charset="utf-8"><div id="admin-shell-test"></div><script defer src="shell.js"></script>');
  const flags = [
    "--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run",
    "--enable-logging=stderr", `--user-data-dir=${  join(dir, "profile")}`,
  ];
  if (process.env.CHROMIUM_NO_SANDBOX === "1") flags.push("--no-sandbox");
  const browser = spawn(process.env.CHROMIUM_BIN || "chromium", [...flags, pathToFileURL(page).href], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  const closed = once(browser, "close");
  let timer;
  try {
    await new Promise((resolve, reject) => {
      let output = "";
      timer = setTimeout(() => reject(new Error(`Chromium did not finish the admin-shell-shapes fixture: ${  output}`)), 25000);
      browser.once("error", reject);
      browser.once("exit", (status) => reject(new Error(`Chromium exited ${  status  }: ${  output}`)));
      browser.stderr.setEncoding("utf8").on("data", (chunk) => {
        output = (output + chunk).slice(-8000);
        const verdict = /"(ADMIN_SHELL_SHAPES_BROWSER_(?:PASS|FAIL:[^"]+))", source:/.exec(output)?.[1];
        if (verdict === "ADMIN_SHELL_SHAPES_BROWSER_PASS") resolve();
        else if (verdict) reject(new Error(verdict));
      });
    });
  } finally {
    clearTimeout(timer);
    browser.kill();
    await closed.catch(() => {});
  }
  console.log("Admin shell shape browser: malformed metrics and banners neutral; valid data recovered.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
