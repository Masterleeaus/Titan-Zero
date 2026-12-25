// Run from the repository root after npm ci: node scripts/test-academy-enrolment-browser.mjs
// Set CHROMIUM_BIN for a non-default Chromium executable.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";

const dir = await mkdtemp(join(tmpdir(), "titan-academy-enrolment-browser-"));
try {
  await build({
    entryPoints: ["tests/fixtures/academy-enrolment-browser/enrolment.tsx"],
    platform: "browser",
    bundle: true,
    target: "chrome120",
    outfile: join(dir, "enrolment.js"),
    define: { "process.env.NODE_ENV": '"development"' },
    logLevel: "error",
  });
  const page = join(dir, "index.html");
  await writeFile(page, '<!doctype html><meta charset="utf-8"><div id="enrolment-test"></div><script defer src="enrolment.js"></script>');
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
      timer = setTimeout(() => reject(new Error(`Chromium did not finish the Academy enrolment fixture: ${  output}`)), 20000);
      browser.once("error", reject);
      browser.once("exit", (status) => reject(new Error(`Chromium exited ${  status  }: ${  output}`)));
      browser.stderr.setEncoding("utf8").on("data", (chunk) => {
        output = (output + chunk).slice(-8000);
        const verdict = /"(ACADEMY_ENROLMENT_BROWSER_(?:PASS|FAIL:[^"]+))", source:/.exec(output)?.[1];
        if (verdict === "ACADEMY_ENROLMENT_BROWSER_PASS") resolve();
        else if (verdict) reject(new Error(verdict));
      });
    });
  } finally {
    clearTimeout(timer);
    browser.kill();
    await closed.catch(() => {});
  }
  console.log("Academy enrolment browser: explicit manager selection, receipt and uncertainty passed.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
