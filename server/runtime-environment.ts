// Load deployment configuration once, before the boot security guard or database
// pools read process.env. Explicit production/staging values must never be
// replaced by a copied .env file or a stale PM2 dotenv override.
import dotenv, { type DotenvConfigOptions } from "dotenv";
import { createRequire } from "node:module";

const env = process.env;
const staging = env.DEPLOY_ENV === "staging";
const deployment = staging || env.DEPLOY_ENV === "production" || env.NODE_ENV === "production";

// The staging shell entrypoints require these values and intentionally export an
// empty AUTH_DATABASE_URL for shared mode. Refuse direct/incomplete staging boot
// before dotenv can restore a file's production database or port.
if (staging && (!env.DATABASE_URL?.trim() || env.AUTH_DATABASE_URL === undefined ||
    !/^[1-9][0-9]{0,4}$/.test(env.PORT ?? "") || Number(env.PORT) > 65535 || env.PORT === "5000")) {
  throw new Error("Staging requires explicit database, auth override and non-production port before loading dotenv");
}

// These are dotenv's exported option readers used by dotenv/config. Keep its
// existing local-development path/CLI/override behavior; for deployed processes
// only, force non-override regardless of either option source (even "false" is a
// truthy override string in dotenv).
const load = createRequire(import.meta.url);
const fromEnv = load("dotenv/lib/env-options") as DotenvConfigOptions;
const fromCli = load("dotenv/lib/cli-options") as (args: string[]) => DotenvConfigOptions;
const options = { ...fromEnv, ...fromCli(process.argv) };
dotenv.config(deployment ? { ...options, override: false } : options);
