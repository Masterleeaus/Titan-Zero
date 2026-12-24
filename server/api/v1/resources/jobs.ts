/** /api/v1/jobs, their visits, and /api/v1/me/visits (#1407). Owners and admins manage jobs and visits;
 * any member, staff included, sees and updates only the visits assigned to them. Audit actions match
 * the desk routes. */
import { z } from 'zod';
import { assignJobVisit, changeJobVisit, changeWorkOrder } from '../../../modules/business/job-visit-store.mjs';
import { createJobVisitOnce } from '../../../modules/business/visit-creation-receipts.ts';
import { guardedJobTransition } from '../../../modules/business/job-intake/transition.mjs';
import {
  assignedVisitChangeResult, assignedVisitRecord, changeAssignedVisit, jobRecord, jobStatusRecord, listAssignedVisits, listJobs,
  listJobVisits, readJob, visitRecord, type AssignedVisitChange,
} from '../../../modules/business/job-read.ts';
import { listQuery, pageOf, readPage, uuid, type V1Route } from '../kernel.ts';

const canonicalUuid = uuid.transform(value => value.toLowerCase());
const jobId = z.object({ jobId: canonicalUuid }).strict();
const visitId = z.object({ jobId: canonicalUuid, visitId: canonicalUuid }).strict();
const when = z.string().datetime({ offset: true }).transform(s => new Date(s));
const visitChange = z.discriminatedUnion('status', [
  z.object({ status: z.literal('arrived') }).strict(),
  z.object({ status: z.literal('in_progress') }).strict(),
  z.object({ status: z.literal('completed'), completionNote: z.string().trim().min(1).max(4000) }).strict(),
]);
const id = (v: unknown) => v as string;
// Validate serialized wire shape without stripping the canonical no-op audit symbol.
function verified<T>(schema: z.ZodType, row: T): T {
  if (row !== null && row !== undefined) schema.parse(JSON.parse(JSON.stringify(row)));
  return row;
}

export const jobRoutes: readonly V1Route[] = Object.freeze([
  {
    method: 'get', path: '/jobs', operationId: 'listJobs', tag: 'Jobs', summary: 'List jobs, most recently changed first',
    query: listQuery, response: jobRecord, list: true,
    run: async (db, co, input) => { const { limit, offset } = readPage(input.query); return pageOf(verified(z.array(jobRecord), await listJobs(db, co, limit, offset)), limit, offset); },
  },
  {
    method: 'get', path: '/jobs/:jobId', operationId: 'getJob', tag: 'Jobs', summary: 'Read one job',
    params: jobId, response: jobRecord,
    run: async (db, co, input) => verified(jobRecord, await readJob(db, co, id(input.params.jobId))),
  },
  {
    method: 'patch', path: '/jobs/:jobId/status', operationId: 'changeJobStatus', tag: 'Jobs', summary: 'Schedule, start, complete or cancel a job',
    params: jobId, body: z.object({ status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled']) }).strict(), response: jobStatusRecord,
    audit: { action: 'business.job.transition' },
    run: async (db, co, input) => verified(jobStatusRecord, await guardedJobTransition(db, co, id(input.params.jobId), input.body.status, changeWorkOrder, process.env.JOB_INTAKE_ENABLED === 'true')),
  },
  {
    method: 'get', path: '/jobs/:jobId/visits', operationId: 'listJobVisits', tag: 'Jobs', summary: 'List a job\'s visits, earliest first',
    params: jobId, query: listQuery, response: visitRecord, list: true,
    run: async (db, co, input) => {
      const { limit, offset } = readPage(input.query);
      const rows = await listJobVisits(db, co, id(input.params.jobId), limit, offset);
      return rows ? pageOf(verified(z.array(visitRecord), rows), limit, offset) : null;
    },
  },
  {
    method: 'post', path: '/jobs/:jobId/visits', operationId: 'createJobVisit', tag: 'Jobs', summary: 'Schedule a visit for a job',
    params: jobId, body: z.object({ start: when, end: when }).strict(), idempotent: true, response: visitRecord,
    audit: { action: 'business.visit.create' },
    run: async (db, co, input, actor) => verified(visitRecord, await createJobVisitOnce(db, co, actor, id(input.params.jobId), id(input.idempotencyKey), input.body.start as Date, input.body.end as Date)),
  },
  {
    method: 'patch', path: '/jobs/:jobId/visits/:visitId/assignment', operationId: 'assignJobVisit', tag: 'Jobs', summary: 'Assign a visit to a staff member',
    params: visitId, body: z.object({ userId: canonicalUuid }).strict(), response: visitRecord,
    audit: { action: 'business.visit.assign' },
    run: async (db, co, input) => verified(visitRecord, await assignJobVisit(db, co, id(input.params.jobId), id(input.params.visitId), id(input.body.userId))),
  },
  {
    method: 'patch', path: '/jobs/:jobId/visits/:visitId/status', operationId: 'changeJobVisitStatus', tag: 'Jobs', summary: 'Record arrival, start, completion or cancellation of a visit',
    params: visitId, body: z.object({ status: z.enum(['arrived', 'in_progress', 'completed', 'cancelled']), completionNote: z.string().trim().min(1).max(4000).nullable().optional() }).strict(), response: visitRecord,
    audit: { action: 'business.visit.transition' },
    run: async (db, co, input) => verified(visitRecord, await changeJobVisit(db, co, id(input.params.jobId), id(input.params.visitId), input.body.status, (input.body.completionNote as string | null | undefined) ?? null)),
  },
  {
    method: 'get', path: '/me/visits', operationId: 'listMyVisits', tag: 'My work', summary: 'List the visits assigned to me, open ones first',
    requiredRole: 'member', query: listQuery, response: assignedVisitRecord, list: true,
    run: async (db, co, input, actor) => { const { limit, offset } = readPage(input.query); return pageOf(verified(z.array(assignedVisitRecord), await listAssignedVisits(db, co, actor, limit, offset)), limit, offset); },
  },
  {
    method: 'patch', path: '/me/visits/:jobId/:visitId/status', operationId: 'changeMyVisitStatus', tag: 'My work', summary: 'Record arrival, start or completion of a visit assigned to me',
    requiredRole: 'member', params: visitId, body: visitChange, response: assignedVisitChangeResult,
    // The store writes its own receipt (source: assigned-staff), only for a real change.
    run: async (db, co, input, actor) => verified(assignedVisitChangeResult, await changeAssignedVisit(db, co, actor, id(input.params.jobId), id(input.params.visitId), input.body as AssignedVisitChange)),
  },
]);
