/** OpenAPI 3.1 document built from the same v1 route declarations the server mounts (#1407). */
import { z, type ZodType } from 'zod';
import { API_V1_PREFIX, IDEMPOTENCY_HEADER, type V1Route } from './kernel.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON Schema documents are open-ended. ratchet-allow-any
type Json = Record<string, any>; // ratchet-allow-any
function schema(s: ZodType): Json {
  const out = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Json;
  delete out.$schema;
  return out;
}
function responseSchema(s: ZodType): Json {
  const out = z.toJSONSchema(s, { io: 'output', unrepresentable: 'any' }) as Json;
  delete out.$schema;
  return out;
}
function parameters(where: 'path' | 'query', s: ZodType | undefined): Json[] {
  if (!s) return [];
  const object = schema(s);
  const required = new Set<string>(object.required ?? []);
  return Object.entries<Json>(object.properties ?? {}).map(([name, value]) => ({ name, in: where, required: where === 'path' || required.has(name), schema: value }));
}
const ERRORS: Record<string, string> = {
  '400': 'The request is not valid',
  '401': 'Sign-in required',
  '402': 'A paid plan is required',
  '403': 'Not allowed for this business or role',
  '404': 'Not found in this business',
  '409': 'Conflicts with the current record; reload and retry',
  '429': 'Too many requests; retry after the Retry-After seconds',
  '500': 'The operation failed',
  '503': 'A current consistent record is temporarily unavailable; refresh and retry',
};

export function buildOpenApi(routes: readonly V1Route[], info: { version: string } = { version: '1.0.0' }): Json {
  const paths: Json = {};
  for (const r of routes) {
    const path = API_V1_PREFIX + r.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const item = r.list
      ? { type: 'object', properties: { data: { type: 'array', items: responseSchema(r.response) }, nextCursor: { type: ['string', 'null'] } }, required: ['data', 'nextCursor'], additionalProperties: false }
      : { type: 'object', properties: { data: responseSchema(r.response) }, required: ['data'], additionalProperties: false };
    const operation: Json = {
      operationId: r.operationId,
      summary: r.summary,
      tags: [r.tag],
      ...(r.paidPlan ? { 'x-titan-paid-plan': true } : {}),
      ...(r.noStore ? { 'x-titan-no-store': true } : {}),
      'x-titan-role': r.requiredRole === 'owner' ? 'owner' : r.requiredRole === 'member' ? 'any member' : 'owner or admin',
      parameters: [
        ...parameters('path', r.params),
        ...parameters('query', r.query),
        ...(r.idempotent ? [{ name: IDEMPOTENCY_HEADER.replace(/(^|-)([a-z])/g, (_m, a, b) => a + b.toUpperCase()), in: 'header', required: true, schema: { type: 'string', format: 'uuid' } }] : []),
      ],
      responses: {
        '200': { description: 'OK', content: { 'application/json': { schema: item } } },
        ...Object.fromEntries(Object.entries(ERRORS).map(([code, description]) => [code, { $ref: `#/components/responses/E${code}`, description }])),
      },
    };
    if (r.body) operation.requestBody = { required: true, content: { 'application/json': { schema: schema(r.body) } } };
    (paths[path] ??= {})[r.method] = operation;
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Titan Zero internal API', version: info.version, description: 'Internal API for the Titan Zero app, chatbot PWA and Front Desk plugin. See docs/API.md. Outside developer access is not offered (#1117).' },
    servers: [{ url: '/' }],
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { Error: { type: 'object', properties: { error: { type: 'string' }, code: { type: 'string' }, paymentOutcome: { type: 'string', enum: ['not_recorded', 'recorded_then_reversed'], description: 'Present only for typed payment-record outcomes verified by the canonical locked writer; absent on ambiguous errors.' } }, required: ['error'] } },
      responses: Object.fromEntries(Object.entries(ERRORS).map(([code, description]) => [`E${code}`, { description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }])),
    },
  };
}
