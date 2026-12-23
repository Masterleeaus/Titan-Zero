import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";
import { readFileSync } from "node:fs";

// Issue #699: files git never tracks are not linted either. Build output that `npm run build` writes
// next to the sources (server/storage.js, shared/schema.js, ...) is listed in .gitignore, so this keeps
// it out of the lint without a second list to maintain. Converts gitignore lines to ESLint globs.
export function gitignoreToGlobs(text) {
  const globs = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    if (negated) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    const anchored = line.startsWith("/") || line.replace(/\/$/, "").includes("/");
    let glob = line.replace(/^\//, "").replace(/\/$/, "");
    if (!anchored) glob = `**/${glob}`;
    const forms = dirOnly ? [`${glob}/**`] : [glob, `${glob}/**`];
    for (const form of forms) globs.push(negated ? `!${form}` : form);
  }
  return globs;
}

const gitignored = gitignoreToGlobs(readFileSync(new URL("./.gitignore", import.meta.url), "utf8"));

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2022,
      },
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    rules: {
      "semi": ["error", "always"],
      "quotes": ["warn", "double", { "avoidEscape": true, "allowTemplateLiterals": true }],
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-extend-native": "error",
      "no-global-assign": "error",
      "no-var": "error",
      "prefer-const": "warn",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { 
        "argsIgnorePattern": "^_",
        "varsIgnorePattern": "^_"
      }],
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/explicit-function-return-type": "off",
      "@typescript-eslint/no-non-null-assertion": "warn",
      "camelcase": ["warn", { 
        "properties": "never",
        "ignoreDestructuring": true,
        "ignoreImports": true,
        "ignoreGlobals": true,
        "allow": ["^[a-z]+(_[a-z]+)*$"]
      }],
      "new-cap": ["warn", { 
        "newIsCap": true, 
        "capIsNew": false,
        "properties": false
      }],
      "radix": "error",
      "eqeqeq": ["warn", "always", { "null": "ignore" }],
      "no-console": "off",
      "no-debugger": "error",
      "no-alert": "error",
      "no-empty": ["error", { "allowEmptyCatch": true }],
      "no-duplicate-imports": "error",
      "no-useless-constructor": "off",
      "@typescript-eslint/no-useless-constructor": "warn",
      "prefer-template": "warn",
      "no-nested-ternary": "warn",
      "max-depth": ["warn", 4],
      "complexity": ["warn", 20],
      "no-throw-literal": "error",
      "prefer-promise-reject-errors": "error",
    },
  },
  {
    files: ["**/*.tsx", "**/*.jsx"],
    rules: {
      "camelcase": "off",
    },
  },
  {
    files: ["server/**/*.ts"],
    rules: {
      "no-console": "off",
    },
  },
  {
    // These exact original donor snapshots are blob-tested by donor-starter-planning-source
    // and donor-evidence-to-cash-source tests. Preserve original bytes, not native style.
    // No production callers; every other rule and every native adaptation stays linted.
    files: [
      "server/workforce/settings/starter-evidence-to-cash-source/source/titan-workforce/starter-agents/invoicing/invoicing-agent.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/quote/quote-agent.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-adapter.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-adversarial-batch.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-approval-escalation.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-certification.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-cleaning-requirements.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-conflict-detector.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-matcher.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-observability.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-offline-replay.mjs",
      "server/workforce/settings/starter-planning-source/source/titan-workforce/starter-agents/scheduling/scheduling-state-machine.mjs",
    ],
    rules: { "semi": "off" },
  },
  {
    ignores: [
      ...gitignored,
      "node_modules/",
      "dist/",
      "build/",
      // Issue #699: reference material and vendored third-party code, not part of the app's own source.
      "_TITAN_HANDOFF/",
      "Chatbot Source Files/", // Reference snapshots; active app source remains linted.
      // Sorted donor engines kept as reference source to port, never run (Workforce-Source/BLUEPRINT.md).
      "Workforce-Source/port/",
      "vendor/",
      "**/*.min.js",
      "**/*.config.js",
      "**/*.config.ts",
      "drizzle.config.ts",
    ],
  }
);
