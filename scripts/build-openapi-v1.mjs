// Writes docs/api/openapi-v1.json from the mounted v1 route declarations (#1407).
// Run: node --experimental-transform-types scripts/build-openapi-v1.mjs
import { writeFileSync } from 'node:fs';
import { V1_ROUTES } from '../server/api/v1/routes.ts';
import { buildOpenApi } from '../server/api/v1/openapi.ts';
writeFileSync(new URL('../docs/api/openapi-v1.json', import.meta.url), JSON.stringify(buildOpenApi(V1_ROUTES), null, 2) + '\n');
console.log('docs/api/openapi-v1.json written');
