/** /api/v1/services (#1407): the business's service catalogue. Owner or admin. No hard delete; archive with active:false. */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import { createServiceOnce, listServices, readService, replaceService } from '../../../modules/business/service-catalogue.mjs';
import { serviceFields, serviceRecord } from '../../../modules/business/service-schema.ts';
import { listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';

const serviceId = z.object({ serviceId: uuid }).strict();
export const serviceRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/services', operationId: 'listServices', tag: 'Services', summary: 'List services by name',
    query: listQuery.extend({ includeInactive: z.enum(['true', 'false']).optional() }).strict(),
    response: serviceRecord, list: true,
    run: async (client, companyId, input) => {
      const { limit, offset } = readPage(input.query);
      return pageOf(await listServices(client, companyId, { includeInactive: input.query.includeInactive === 'true', limit, offset }), limit, offset);
    },
  },
  {
    method: 'get', path: '/services/:serviceId', operationId: 'getService', tag: 'Services', summary: 'Read one service',
    params: serviceId, response: serviceRecord,
    run: (client, companyId, input) => readService(client, companyId, input.params.serviceId),
  },
  {
    method: 'post', path: '/services', operationId: 'createService', tag: 'Services', summary: 'Create a service',
    body: serviceFields, idempotent: true, response: serviceRecord,
    audit: { action: 'business.service.create' },
    run: async (client, companyId, input) => {
      // The Idempotency-Key becomes the service id, so an exact retry returns the same row.
      const row = await createServiceOnce(client, companyId, input.idempotencyKey, input.body);
      if (!row) throw new BusinessHttpError(409, 'This Idempotency-Key was already used for a different service.', 'IDEMPOTENCY_KEY_REUSED');
      return row;
    },
  },
  {
    method: 'put', path: '/services/:serviceId', operationId: 'replaceService', tag: 'Services', summary: 'Replace a service at its current version',
    params: serviceId, body: serviceFields.extend({ expectedVersion: z.number().int().min(1).max(2147483646) }).strict(), response: serviceRecord,
    audit: { action: 'business.service.replace' },
    run: async (client, companyId, input) => {
      const { expectedVersion, ...fields } = input.body as Record<string, unknown> & { expectedVersion: number };
      const row = await replaceService(client, companyId, input.params.serviceId, expectedVersion, fields);
      if (!row) throw new BusinessHttpError(409, 'The service changed or is unavailable. Reload it and try again.', 'VERSION_CONFLICT');
      return row;
    },
  },
]);
