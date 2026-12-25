#!/usr/bin/env node

/**
 * Build Plugin Backend - Compiles plugin TypeScript to JavaScript for production
 * 
 * In production, Node.js cannot import .ts files directly.
 * This script compiles each plugin's TypeScript entry point and dependencies to JavaScript.
 * 
 * Usage: node scripts/build-plugin-backend.js
 */

import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const pluginsDir = path.join(projectRoot, 'plugins');
function compiledSpecifier(specifier) {
  if (specifier.endsWith('.ts')) return specifier.slice(0, -3) + '.js';
  if (/\.(?:js|mjs|cjs|json)$/.test(specifier)) return specifier;
  return specifier + '.js';
}

let typescript;
async function rewriteModuleSpecifiers(filename, content) {
  // Both build/preparation entry points install the pinned TypeScript dev dependency.
  // Load it only when a TypeScript plugin is actually compiled.
  const ts = typescript ??= (await import('typescript')).default;
  const source = ts.createSourceFile(filename, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (source.parseDiagnostics.length) throw new Error('Compiled plugin JavaScript is not parseable');
  const edits = [];
  function record(node) {
    if (!node || !ts.isStringLiteral(node) || !/^\.\.?\//.test(node.text)) return;
    const compiled = compiledSpecifier(node.text);
    if (compiled !== node.text) edits.push({ start: node.getStart(source), end: node.end, text: JSON.stringify(compiled) });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) record(node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) record(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    content = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
  }
  return content;
}

console.log('╔════════════════════════════════════════════════════════════╗');
console.log('║     Building Plugin Backend (TypeScript → JavaScript)      ║');
console.log('╚════════════════════════════════════════════════════════════╝');
console.log('');

const targetPlugins = process.argv.slice(2);
if (!fs.existsSync(pluginsDir)) {
  if (targetPlugins.length) {
    console.error('Requested plugin directory is missing');
    process.exit(1);
  }
  console.log('No plugins directory found. Skipping.');
  process.exit(0);
}
let plugins = fs.readdirSync(pluginsDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name);

if (plugins.length === 0) {
  if (targetPlugins.length) {
    console.error('Requested plugin directory is missing');
    process.exit(1);
  }
  console.log('No plugins found. Skipping.');
  process.exit(0);
}

if (targetPlugins.length > 0) {
  if (targetPlugins.some(name => !plugins.includes(name))) {
    console.error('Requested plugin directory is missing');
    process.exit(1);
  }
  plugins = plugins.filter(p => targetPlugins.includes(p));
  console.log(`Building only specified plugin(s): ${plugins.join(', ')}`);
} else {
  console.log(`Found ${plugins.length} plugin(s): ${plugins.join(', ')}`);
}
console.log('');

let successCount = 0;
let errorCount = 0;

for (const pluginName of plugins) {
  const pluginPath = path.join(pluginsDir, pluginName);
  const manifestPath = path.join(pluginPath, 'plugin.json');
  
  if (!fs.existsSync(manifestPath)) {
    console.log(`⚠️  Skipping ${pluginName}: no plugin.json`);
    continue;
  }
  
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    
    if (!manifest.entryPoint || !manifest.entryPoint.endsWith('.ts')) {
      console.log(`⚠️  Skipping ${pluginName}: entryPoint is not TypeScript`);
      continue;
    }
    
    console.log(`📦 Building ${manifest.displayName || pluginName}...`);
    
    // Find all TypeScript files in the plugin directory (excluding node_modules)
    const tsFiles = [];
    
    function findTsFiles(dir) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && entry.name !== 'dist' && entry.name !== 'frontend' && entry.name !== 'ui') {
            findTsFiles(fullPath);
          }
        } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
          tsFiles.push(fullPath);
        }
      }
    }
    
    findTsFiles(pluginPath);
    
    // A declared backend entry must be a regular file in the actual compilation set.
    // In particular, an excluded frontend directory or an absent entry must not
    // let a helper-only build report success. Traversal ignores symbolic links.
    const declaredEntry = path.resolve(pluginPath, manifest.entryPoint);
    const entryRelative = path.relative(pluginPath, declaredEntry);
    if (path.isAbsolute(manifest.entryPoint) || !entryRelative || path.isAbsolute(entryRelative) ||
        entryRelative === '..' || entryRelative.startsWith('..' + path.sep) ||
        !tsFiles.includes(declaredEntry)) {
      throw new Error('TypeScript entryPoint is not a regular backend file in the compilation set');
    }
    
    console.log(`   Found ${tsFiles.length} TypeScript file(s)`);
    
    const errorsBeforePlugin = errorCount;
    // Use esbuild to compile each TypeScript file to JavaScript
    // Keep the same directory structure
    for (const tsFile of tsFiles) {
      const relativePath = path.relative(pluginPath, tsFile);
      const jsFile = tsFile.replace(/\.ts$/, '.js');
      
      try {
        // Never follow an existing output symlink outside the plugin.
        if (fs.lstatSync(jsFile, { throwIfNoEntry: false })?.isSymbolicLink()) {
          throw new Error('Plugin output is a symbolic link');
        }
        // Use esbuild for fast compilation
        execSync(`npx esbuild "${tsFile}" --outfile="${jsFile}" --format=esm --platform=node --target=node18`, {
          cwd: projectRoot,
          stdio: 'pipe'
        });
        
        // Post-process: Add .js extension to relative imports (required by Node.js ESM)
        if (!fs.lstatSync(jsFile).isFile()) {
          throw new Error('Plugin output is not a regular file');
        }
        let content = fs.readFileSync(jsFile, 'utf-8');
        
        content = await rewriteModuleSpecifiers(jsFile, content);

        fs.writeFileSync(jsFile, content, 'utf-8');
        console.log(`   ✓ ${relativePath}`);
      } catch (err) {
        console.error(`   ✗ ${relativePath}: ${err.message}`);
        errorCount++;
      }
    }
    
    if (errorCount === errorsBeforePlugin) {
      successCount++;
      console.log(`   ✅ ${manifest.displayName || pluginName} compiled`);
    }
    console.log('');
    
  } catch (error) {
    console.error(`❌ Error building ${pluginName}:`, error.message);
    errorCount++;
  }
}

console.log('════════════════════════════════════════════════════════════');
console.log(`✅ Built ${successCount} plugin(s)`);
if (errorCount > 0) {
  console.log(`❌ ${errorCount} error(s)`);
  process.exitCode = 1;
}
console.log('');
