// Source-text helper for the tests that inspect the public widget routes.
// server/modules/widget/public-widget-routes.ts registers the session routes from two sibling modules
// (issue #17). Reading the entry file plus both modules as one string keeps the assertions about the same code.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const WIDGET_ROUTES = 'server/modules/widget/public-widget-routes.ts';
export const WIDGET_ROUTE_FILES = [
  WIDGET_ROUTES,
  'server/modules/widget/widget-session-routes.ts',
  'server/modules/widget/widget-session-tool-routes.ts',
  'server/modules/widget/widget-booking-route.ts',
];

export function readWidgetRouteSources() {
  return WIDGET_ROUTE_FILES.map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');
}
