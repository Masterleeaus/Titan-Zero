#!/usr/bin/env node

/**
 * Build Server Dependencies for Plugins
 * 
 * Compiles shared server dependencies (db.ts, services, etc.) to standalone JavaScript files
 * that plugins can import in production.
 * 
 * In development, plugins import from ../../../server/db.ts via tsx.
 * In production, plugins need ../../../server/db.js which this script creates.
 * 
 * Usage: node scripts/build-server-deps.js
 */

import { execSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

console.log('╔════════════════════════════════════════════════════════════╗');
console.log('║   Building Server Dependencies for Plugin Production Use   ║');
console.log('╚════════════════════════════════════════════════════════════╝');
console.log('');

const filesToCompile = [
  'shared/schema.ts',
  'server/db.ts',
  'server/runtime-environment.ts',
  'server/auth/auth-pool-mode.ts',
  'server/storage.ts',
  'server/storage/types.ts',
  'server/storage/index.ts',
  'server/storage/analytics-helpers.ts',
  'server/services/contact-upload-service.ts',
  'server/utils/batch-utils.ts',
  'server/services/google-calendar/google-calendar.service.ts',
  'server/services/google-sheets/google-sheets.service.ts',
  'server/services/rag-knowledge.ts',
  'server/utils/logger.ts',
  'server/services/webhook-delivery.ts',
  'server/utils/url-validator.ts',
  'server/utils/domain.ts',
  'server/services/appointment-elevenlabs-tool.ts',
  'server/services/play-audio-elevenlabs-tool.ts',
  'server/services/rag-elevenlabs-tool.ts',
  'server/services/form-elevenlabs-tool.ts',
];

// Only explicit .ts paths need their suffix replaced; existing JavaScript/JSON
// imports must retain their suffix and extensionless TypeScript imports gain .js.
function compiledSpecifier(specifier) {
  if (specifier.endsWith('.ts')) return specifier.slice(0, -3) + '.js';
  if (/\.(?:js|mjs|cjs|json)$/.test(specifier)) return specifier;
  return specifier + '.js';
}

function fixImportPaths(filePath, content) {
  const dir = path.dirname(filePath);
  
  content = content.replace(
    /from\s+["']@shared\/([^"']+)["']/g,
    (match, modulePath) => {
      const sharedDir = path.join(projectRoot, 'shared');
      const relativePath = path.relative(path.join(projectRoot, dir), sharedDir);
      const normalizedPath = relativePath.replace(/\\/g, '/');
      const prefix = normalizedPath.startsWith('.') ? normalizedPath : './' + normalizedPath;
      return `from "${compiledSpecifier(`${prefix}/${modulePath}`)}"`;
    }
  );
  
  content = content.replace(
    /from\s+["'](\.\.?\/[^"']+)["']/g,
    (match, importPath) => {
      return `from "${compiledSpecifier(importPath)}"`;
    }
  );
  
  // A relative side-effect import (the runtime environment loader) is also an
  // actual ESM dependency, not a from-clause. Match only a whole import line.
  content = content.replace(
    /^(\s*import\s+)(["'])(\.\.?\/[^"']+)\2; *$/gm,
    (match, prefix, quote, importPath) => `${prefix}${quote}${compiledSpecifier(importPath)}${quote};`
  );
  return content;
}

async function compileFile(relativePath) {
  const fullPath = path.join(projectRoot, relativePath);
  const outputPath = fullPath.replace(/\.ts$/, '.js');
  
  if (!fs.existsSync(fullPath)) {
    console.log(`⚠️  Skipping ${relativePath}: file not found`);
    return false;
  }
  
  console.log(`📦 Building ${relativePath}...`);
  
  try {
    execSync(`npx esbuild "${fullPath}" --outfile="${outputPath}" --format=esm --platform=node --target=node18`, {
      cwd: projectRoot,
      stdio: 'pipe'
    });
    
    let content = fs.readFileSync(outputPath, 'utf-8');
    content = fixImportPaths(relativePath, content);
    fs.writeFileSync(outputPath, content, 'utf-8');
    
    console.log(`   ✅ ${path.basename(outputPath)}`);
    return true;
  } catch (error) {
    console.error(`   ❌ Failed: ${error.message}`);
    return false;
  }
}

// The standalone generated DB entry is shipped in the production image. A
// successful esbuild invocation does not prove Node can resolve its imports.
function verifyCompiledDatabaseEntry() {
  const entry = pathToFileURL(path.join(projectRoot, 'server/db.js')).href;
  const fixtureDir = fs.mkdtempSync(path.join(tmpdir(), 'tz-compiled-db-'));
  const fixtureEnv = path.join(fixtureDir, '.env');
  let result;
  try {
    fs.writeFileSync(fixtureEnv, [
      'DATABASE_URL=postgres://fixture@127.0.0.1:1/compiled_file_fixture',
      'AUTH_DATABASE_URL=postgres://fixture@127.0.0.1:1/compiled_file_auth_fixture',
      'PORT=5000',
      'TZ_COMPILED_FIXTURE_MARKER=loaded',
    ].join('\n'), { mode: 0o600 });
    result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { pool, authPool } = await import(${JSON.stringify(entry)});
    if (pool.totalCount !== 0 || authPool !== pool ||
        new URL(pool.options.connectionString).pathname !== '/compiled_entry_fixture' ||
        process.env.PORT !== '5050' || process.env.TZ_COMPILED_FIXTURE_MARKER !== 'loaded') {
      throw new Error('Compiled database entry did not preserve the synthetic configuration');
    }
    await pool.end();
  `], {
    cwd: projectRoot,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://fixture@127.0.0.1:1/compiled_entry_fixture',
      AUTH_DATABASE_URL: '',
      AUTH_SECRETS_ISOLATED: 'false',
      PORT: '5050',
      DOTENV_CONFIG_OVERRIDE: 'true',
      DOTENV_CONFIG_PATH: fixtureEnv,
    },
    encoding: 'utf8',
    timeout: 60000,
    });
  } finally {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
  if (result.status !== 0) {
    // No deployment secrets are present in the child; its error code and import
    // stack can identify a missing emitted dependency.
    throw new Error('Compiled database entry failed to load: ' + (result.stderr || result.error?.message || result.status));
  }
  console.log('✅ Verified standalone compiled database module loads without opening a connection');
}

async function main() {
  let successCount = 0;
  let failCount = 0;
  
  for (const file of filesToCompile) {
    if (await compileFile(file)) successCount++;
    else failCount++;
  }
  
  console.log('');
  console.log('════════════════════════════════════════════════════════════');
  console.log(`✅ Built ${successCount} dependencies`);
  if (failCount > 0) {
    console.log(`❌ ${failCount} failed`);
    process.exit(1);
  }
  verifyCompiledDatabaseEntry();
  console.log('');
}

main().catch(err => {
  console.error('Build failed:', err);
  process.exit(1);
});
