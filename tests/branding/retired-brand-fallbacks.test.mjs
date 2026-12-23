// #54: MVP surfaces fall back to the current platform name, never the retired "Supercharged" brand.
// Custom company branding still wins; PRODUCT_NAME stays only where integrations need the compatibility identifier.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const files = [
  'client/src/pages/LoginPage.tsx',
  'client/src/pages/LandingPage.tsx',
  'client/src/components/landing/SEOHead.tsx',
  'client/src/pages/Dashboard.tsx',
  'client/src/components/admin/SMTPSettings.tsx',
  'client/src/components/admin/SEOModule.tsx',
  'client/src/pages/workforce/Controls.tsx',
];

test('login, landing, SEO, dashboard and admin settings carry no retired brand fallback', () => {
  for (const file of files) {
    const source = readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /Supercharged|AgentLabs/, file);
  }
});

test('fallbacks use the shared platform name and keep custom company branding first', () => {
  const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  // The public landing page (#1299) is Titan Zero's own marketing page, so it names the product directly; it still
  // puts a custom company name first in its site name.
  for (const file of files.slice(0, 6).filter(f => f !== 'client/src/pages/LandingPage.tsx')) assert.match(read(file), /import \{ PLATFORM_UI_NAME \} from "@shared\/brand";/, file);
  assert.match(read('client/src/pages/LoginPage.tsx'), /branding\.app_name \|\| PLATFORM_UI_NAME/);
  assert.match(read('client/src/pages/LandingPage.tsx'), /ogSiteName=\{branding\.app_name \|\| "Titan Zero"\}/);
  assert.match(read('client/src/components/landing/SEOHead.tsx'), /ogSiteName \|\| branding\.app_name \|\| PLATFORM_UI_NAME;/);
});
