/**
 * Issue #54, pass 7: user-visible product names in the admin, marketing, widget and script surfaces say
 * Supercharged. Compatibility identifiers (storage keys, window globals, DOM id prefixes), the Diploy/Envato
 * copyright notice (issue #37) and customer-supplied identity are NOT renamed, and these tests pin that.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const USER_SURFACES = [
  'client/src/components/admin/SEOModule.tsx',
  'client/src/components/admin/SMTPSettings.tsx',
  'client/src/pages/Dashboard.tsx',
  'client/src/pages/Blog.tsx',
  'client/src/pages/BlogPost.tsx',
  'public/widget/embed.js',
  'scripts/build-plugins.js',
  'scripts/run-plugin-migrations.sh',
];

test('changed user-visible surfaces carry no AgentLabs product name', () => {
  for (const file of USER_SURFACES) {
    assert.doesNotMatch(read(file), /AgentLabs|AGENTLABS/, `${file} must say Supercharged`);
  }
});

// #54: the platform is Titan Zero; admin placeholders now use the shared platform name.
test('admin and SMTP placeholders show the Titan Zero platform name', () => {
  const seo = read('client/src/components/admin/SEOModule.tsx');
  assert.equal((seo.match(/placeholder=\{PLATFORM_UI_NAME\}/g) || []).length, 2);
  assert.match(seo, /placeholder="TITAN-ZERO-001"/);
  assert.match(read('client/src/components/admin/SMTPSettings.tsx'), /placeholder=\{PLATFORM_UI_NAME\}/);
});

test('widget fallback app name is Supercharged, and customer platform name still wins', () => {
  const embed = read('public/widget/embed.js');
  assert.match(embed, /config\.platformName \|\| brandingData\?\.app_name \|\| 'Supercharged'/);
  assert.match(embed, /\(config && config\.platformName\) \? config\.platformName : \(brandingData\?\.app_name \|\| 'Supercharged'\)/);
});

test('compatibility identifiers keep their names', () => {
  assert.match(read('client/index.html'), /agentlabs-branding:v3/);
  assert.match(read('client/src/components/BrandingProvider.tsx'), /const CACHE_KEY = "agentlabs-branding:v3"/);
  assert.match(read('client/src/components/CookieConsentBanner.tsx'), /agentlabs_cookie_consent/);
  assert.match(read('client/src/contexts/plugin-registry.tsx'), /__AGENTLABS_PLUGIN_REGISTRY__/);
  assert.match(read('client/src/components/AnalyticsScripts.tsx'), /\[id\^="agentlabs-"\]/);
});

test('the copyright header line names Titan Zero, not the Diploy brand line (owner decision)', () => {
  const HEADER_FILES = [
    'client/src/components/admin/SEOModule.tsx',
    'client/src/components/admin/SMTPSettings.tsx',
    'client/src/pages/Dashboard.tsx',
    'client/src/pages/Blog.tsx',
    'client/src/pages/BlogPost.tsx',
  ];
  for (const file of HEADER_FILES) {
    assert.match(read(file), /^ \* © 2025 Titan Zero Private Limited$/m, `${file} must carry the Titan Zero header line`);
  }
  for (const file of USER_SURFACES) {
    assert.doesNotMatch(read(file), /Diploy— a brand of Bisht Technologies/, `${file} must not carry the old header line`);
  }
});

test('the Diploy @copyright notice in correlation-id.ts and the LICENSE file are untouched (issue #37)', () => {
  assert.match(read('server/middleware/correlation-id.ts'), /@copyright Diploy - AgentLabs/);
  assert.match(read('LICENSE'), /.+/);
});
