/** /api/v1/customers and their properties (#1407). Any member may read, create and edit, as in the
 * desk directory; deleting needs an owner or admin. Audit receipts match the desk routes. */
import { z } from 'zod';
import { BusinessHttpError } from '../../../modules/business/business-http.mjs';
import {
  CUSTOMER_DETAIL_PROPERTY_LIMIT, createCustomerOnce, createPropertyOnce, customerFields, customerPatch, customerRecord, customerWithProperties,
  deleteCustomer, deleteProperty, listCustomers, listProperties, propertyFields, propertyPatch, propertyRecord,
  readCustomer, updateCustomer, updateProperty,
} from '../../../modules/business/customer-store.ts';
import { listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';

const customerId = z.object({ customerId: uuid }).strict();
const propertyId = z.object({ customerId: uuid, propertyId: uuid }).strict();
const deleted = z.object({ id: z.string().uuid(), deleted: z.literal(true) });
const reused = () => new BusinessHttpError(409, 'This Idempotency-Key was already used for a different, changed or deleted record. Reconcile the original request before creating anything new.', 'IDEMPOTENCY_KEY_REUSED');
async function inUse<T>(work: () => Promise<T>, message: string): Promise<T> {
  try { return await work(); } catch (error) {
    if ((error as { code?: unknown })?.code === '23503') throw new BusinessHttpError(409, message, 'IN_USE');
    throw error;
  }
}
const id = (v: unknown) => v as string;

export const customerRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/customers', operationId: 'listCustomers', tag: 'Customers', summary: 'List customers, most recently changed first',
    requiredRole: 'member', query: listQuery.extend({ search: z.string().trim().min(1).max(120).optional() }).strict(),
    response: customerRecord, list: true,
    run: async (db, co, input) => {
      const { limit, offset } = readPage(input.query);
      return pageOf(await listCustomers(db, co, { search: input.query.search as string | undefined, limit, offset }), limit, offset);
    },
  },
  {
    method: 'get', path: '/customers/:customerId', operationId: 'getCustomer', tag: 'Customers', summary: 'Read a customer with their properties',
    requiredRole: 'member', params: customerId, response: customerWithProperties,
    run: async (db, co, input) => {
      const row = await readCustomer(db, co, id(input.params.customerId));
      if (!row) return null;
      return { ...row, propertiesNextCursor: pageOf(row.properties, CUSTOMER_DETAIL_PROPERTY_LIMIT, 0).nextCursor };
    },
  },
  {
    method: 'post', path: '/customers', operationId: 'createCustomer', tag: 'Customers', summary: 'Create a customer',
    requiredRole: 'member', body: customerFields, idempotent: true, response: customerRecord,
    run: async (db, co, input, actor) => {
      const { row } = await createCustomerOnce(db, co, actor, id(input.idempotencyKey), input.body as z.infer<typeof customerFields>);
      if (!row) throw reused();
      return row;
    },
  },
  {
    method: 'patch', path: '/customers/:customerId', operationId: 'updateCustomer', tag: 'Customers', summary: 'Change some of a customer\'s details',
    requiredRole: 'member', params: customerId, body: customerPatch, response: customerRecord,
    run: (db, co, input, actor) => updateCustomer(db, co, actor, id(input.params.customerId), input.body),
  },
  {
    method: 'delete', path: '/customers/:customerId', operationId: 'deleteCustomer', tag: 'Customers', summary: 'Delete a customer who has no linked work',
    params: customerId, response: deleted,
    run: async (db, co, input, actor) => {
      const row = await inUse(() => deleteCustomer(db, co, actor, id(input.params.customerId)), 'This customer has linked quotes, jobs, bookings or invoices, so it can\'t be deleted.');
      return row ? { id: row.id, deleted: true } : null;
    },
  },
  {
    method: 'get', path: '/customers/:customerId/properties', operationId: 'listCustomerProperties', tag: 'Customers', summary: 'List a customer\'s properties',
    requiredRole: 'member', params: customerId, query: listQuery, response: propertyRecord, list: true,
    run: async (db, co, input) => {
      const { limit, offset } = readPage(input.query);
      const rows = await listProperties(db, co, id(input.params.customerId), { limit, offset });
      return rows ? pageOf(rows, limit, offset) : null;
    },
  },
  {
    method: 'post', path: '/customers/:customerId/properties', operationId: 'createCustomerProperty', tag: 'Customers', summary: 'Add a property to a customer',
    requiredRole: 'member', params: customerId, body: propertyFields, idempotent: true, response: propertyRecord,
    run: async (db, co, input, actor) => {
      const result = await createPropertyOnce(db, co, actor, id(input.params.customerId), id(input.idempotencyKey), input.body as z.infer<typeof propertyFields>);
      if (result.missing) return null;
      if (!result.row) throw reused();
      return result.row;
    },
  },
  {
    method: 'patch', path: '/customers/:customerId/properties/:propertyId', operationId: 'updateCustomerProperty', tag: 'Customers', summary: 'Change some of a property\'s details',
    requiredRole: 'member', params: propertyId, body: propertyPatch, response: propertyRecord,
    run: (db, co, input, actor) => updateProperty(db, co, actor, id(input.params.customerId), id(input.params.propertyId), input.body),
  },
  {
    method: 'delete', path: '/customers/:customerId/properties/:propertyId', operationId: 'deleteCustomerProperty', tag: 'Customers', summary: 'Delete a property with no linked work',
    params: propertyId, response: deleted,
    run: async (db, co, input, actor) => {
      const row = await inUse(() => deleteProperty(db, co, actor, id(input.params.customerId), id(input.params.propertyId)), 'This property has linked jobs, visits or bookings, so it can\'t be deleted.');
      return row ? { id: row.id, deleted: true } : null;
    },
  },
]);
