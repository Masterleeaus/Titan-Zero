import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { pool } from "../../db";
import { authenticateToken, type AuthRequest } from "../../middleware/auth";
import { withTenant, type TenantPool, type TenantQueryClient } from "../../infrastructure/database/tenant-context";
import { decodeCommercialGrant, usableCommercialGrant } from "../../workforce/runtime/commercial-entitlement.ts";
import { getTenantJobCompletionReview, changeTenantJobCompletionReview, JobCompletionReviewError } from "../../workforce/smart-tasks/job-completion-runner.ts";
import { logger } from "../../utils/logger";
import { businessHandler, BusinessHttpError } from "../../modules/business/business-http.mjs";
import { unchangedBusinessRow } from "../../modules/business/business-mutation-result.mjs";
import { listServices, createService, createServiceOnce, readService, replaceService } from "../../modules/business/service-catalogue.mjs";
import { isServiceLabel } from "../../modules/business/service-label.mjs";
import { suggestStarter } from "../../modules/business/onboarding-starter.mjs";
import { planQuoteTransition } from "../../modules/business/quote-lifecycle.mjs";
import { createCatalogueQuote, quoteProjection } from "../../modules/business/quote-create-store.mjs";
import { createMultilineQuote } from "../../modules/business/multiline-quote-store.mjs";
import { bindBookingCustomer, createQuoteForBooking, readBookingHandoff, createJobWithBookingVisit, lockQuoteForTransition, inspectBookingQuoteReissue, reissueBookingQuote } from "../../modules/business/booking-quote-store.mjs";
import { createJobVisit, assignJobVisit, changeJobVisit, changeWorkOrder, getJobVisitPage } from "../../modules/business/job-visit-store.mjs";
import { createServiceInvoice, changeServiceInvoice, recordServicePayment, listServiceInvoiceReceipts } from "../../modules/business/service-invoice-store.mjs";
import { reverseServicePayment } from "../../modules/business/service-invoice-reversal-store.mjs";
import { listServicePaymentMethods, replaceServicePaymentMethod, readServiceInvoicePaymentInstructions } from "../../modules/business/service-payment-method-store.mjs";
import { getJobFinancialSummary, saveJobCosts } from "../../modules/business/job-financial-summary.mjs";
import { registerNativeReportingRoutes } from "./native-reporting-routes";
import { guardedJobTransition } from "../../modules/business/job-intake/transition.mjs";
import { registerJobIntakeRoutes } from "./job-intake-routes";
import { registerFieldCaptureRoutes } from "./field-capture-routes";
import { registerOperationsReviewRoutes } from "./operations-review-routes";
import { createServiceInvoiceShareLink, revokeServiceInvoiceShareLink, readServiceInvoiceShareLink } from "../../modules/business/service-invoice-share-store.mjs";

const uuid = z.string().uuid();
const money = z.number().int().min(0).max(2147483647);
const date = z.string().datetime({ offset: true }).transform(s => new Date(s));
const empty = z.object({}).strict();
const service = z.object({
  name: z.string().refine(isServiceLabel, "Invalid service name").transform(name => name.trim()), description: z.string().max(5000).nullable().optional(),
  pricingMode: z.enum(["fixed","hourly"]), rateCents: money.max(100000000),
  currency: z.string().regex(/^[A-Z]{3}$/), durationMinutes: z.number().int().min(5).max(480),
  active: z.boolean().optional(),
}).strict();
const quoteStatus = z.enum(["sent","approved","declined","expired"]);
const jobStatus = z.enum(["scheduled","in_progress","completed","cancelled"]);
const visitStatus = z.enum(["arrived","in_progress","completed","cancelled"]);
const payment = z.object({
  amountCents: money.min(1), currency: z.string().regex(/^[A-Z]{3}$/),
  method: z.enum(["cash","payid","bank_transfer","card","other"]),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    const parsed=new Date(value+"T00:00:00.000Z");
    return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
  }),
  reference: z.string().trim().min(1).max(128),
  evidenceNote: z.string().trim().min(1).max(1000),
  confirmedReceived: z.literal(true),
}).strict();
const directPaymentMethod=z.enum(["cash","payid","bank_transfer"]);
const paymentMethodParams=z.object({method:directPaymentMethod}).strict();
const paymentMethodSettings=z.object({
  enabled:z.boolean(),currency:z.literal("AUD"),recipientName:z.string().max(200),
  payidValue:z.string().max(254).optional(),bankBsb:z.string().max(7).optional(),bankAccountNumber:z.string().max(10).optional(),
  paymentTerms:z.string().max(2000),confirmedRecipient:z.boolean(),
}).strict();

function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BusinessHttpError(400,"Invalid business request");
  return parsed.data;
}
function input(params: z.ZodType<Record<string, unknown>>, body: z.ZodType<Record<string, unknown>> = empty) {
  return req => ({...checked(params,req.params),...checked(body,req.body ?? {})});
}
const serviceId = z.object({serviceId:uuid}).strict();
const quoteId = z.object({quoteId:uuid}).strict();
const jobId = z.object({jobId:uuid}).strict();
const visitId = z.object({jobId:uuid,visitId:uuid}).strict();
const invoiceId = z.object({invoiceId:uuid}).strict();
const invoicePaymentId = z.object({invoiceId:uuid,paymentId:uuid}).strict();
// Whole-receipt reversal (#1115): an owner records why a receipt was wrong; nothing is deleted or refunded.
const paymentReversal = z.object({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  reason: z.string().trim().min(1).max(1000),
  confirmedReversal: z.literal(true),
}).strict();
const quoteColumns = quoteProjection + ',booking_id AS "bookingId",booking_version AS "bookingVersion",booking_starts_at AS "bookingStartsAt",booking_ends_at AS "bookingEndsAt",booking_staff_user_id AS "bookingStaffUserId",booking_visit_id AS "bookingVisitId",to_jsonb(estimates)->>\'supersedes_quote_id\' AS "supersedesQuoteId"';
const jobColumns = 'id,company_id AS "companyId",client_id AS "clientId",property_id AS "propertyId",title,status,total_cents AS "totalCents",currency,completed_at AS "completedAt"';
const visitColumns = 'id,company_id AS "companyId",work_order_id AS "workOrderId",assigned_user_id AS "assignedUserId",status,scheduled_start AS "scheduledStart",scheduled_end AS "scheduledEnd",arrived_at AS "arrivedAt",completed_at AS "completedAt",tech_notes AS "techNotes"';
const invoiceColumns = 'id,company_id AS "companyId",quote_id AS "quoteId",work_order_id AS "workOrderId",client_id AS "clientId",status,currency,subtotal_cents AS "subtotalCents",tax_cents AS "taxCents",total_cents AS "totalCents",paid_cents AS "paidCents",due_at AS "dueAt",issued_at AS "issuedAt",paid_at AS "paidAt"';

export function registerBusinessWorkflowRoutes(app: Express): void {
  registerNativeReportingRoutes(app);
  registerJobIntakeRoutes(app);
  registerFieldCaptureRoutes(app);
  registerOperationsReviewRoutes(app);
  const prefix = "/api/desk/business";
  const transact = (companyId, work) => withTenant(pool,companyId,work);
  // Creating quotes and invoices needs a current paid plan (Assistant or Agent Teams; owner decision 20 Dec 2026).
  // Reading, issuing, recording payments and the free quote request form are not gated.
  // Require a canonical paid-tier grant, not inference from a legacy positive price.
  // These are non-AI business actions: no provider credential, AI budget or dispatch is required.
  // The security-definer reader checks the scoped tenant and locks the commercial
  // admission key on this same connection. Never borrow a second pool connection.
  const paidPlan = async (companyId: string, client: TenantQueryClient) => {
    const result = await client.query("SELECT * FROM public.company_ai_commercial_grants($1::uuid)", [companyId]);
    return usableCommercialGrant(decodeCommercialGrant(companyId, result.rows));
  };
  const paidActions = new Set(["business.quote.create","business.invoice.create"]);
  const register = (method: "get"|"post"|"patch"|"put", path: string, parse, run, action: string|null = null, resource = (data,input)=>data.id, shouldAudit = (data,input)=>true, requiredRole: "owner"|"admin"|null = null) => {
    const handler = businessHandler({transact,parse,run,action,resource,shouldAudit,requiredRole,paidPlan:action&&paidActions.has(action)?paidPlan:null,log:error=>logger.error("[Business workflow] request failed",error)});
    app[method](prefix+path,authenticateToken as RequestHandler,handler as RequestHandler);
  };
  // Only the authenticated actor and company can select current eligible staff.
  const staffQuery=z.object({
    search:z.string().trim().max(100).optional(),
    limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional(),
    offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional(),
  }).strict();
  register("get","/staff",req=>({...checked(staffQuery,req.query),actor:req.user.id}),
    async(c,co,i)=>(await c.query('SELECT * FROM public.business_list_staff($1,$2,$3,$4,$5)',[co,i.actor,i.search??'',i.limit??100,i.offset??0])).rows);
  // Read-only versioned onboarding suggestions; no provisioning or external effects.
  register("get","/onboarding/starter",req=>checked(z.object({
    industry:z.enum(["cleaning","gardening","trades","general"]),
    currency:z.string().regex(/^[A-Z]{3}$/),
    timezone:z.string().min(1).max(100),
  }).strict(),req.query),(c,co,i)=>suggestStarter(i));
  register("get","/services",req=>checked(z.object({includeInactive:z.enum(["true","false"]).optional()}).strict(),req.query),
    (c,co,i)=>listServices(c,co,{includeInactive:i.includeInactive==="true"}));
  register("get","/services/:serviceId",req=>({...checked(serviceId,req.params),...checked(empty,req.query)}),(c,co,i)=>readService(c,co,i.serviceId));
  register("post","/services",input(empty,service.extend({creationId:uuid.optional()})),async(c,co,{creationId,...fields})=>{
    if(!creationId)return createService(c,co,fields);
    const result=await createServiceOnce(c,co,creationId,fields);
    if(!result)throw new BusinessHttpError(409,"Service creation requires reconciliation");
    return result;
  },"business.service.create");
  register("put","/services/:serviceId",input(serviceId,service.extend({expectedVersion:z.number().int().min(1).max(2147483646)})),
    async(c,co,{serviceId,expectedVersion,...fields})=>{
      const updated=await replaceService(c,co,serviceId,expectedVersion,fields);
      if(!updated)throw new BusinessHttpError(409,"Service unavailable or version changed");
      return updated;
    },"business.service.replace");

  // Explicit fixed SQL projections, bounded lists; no client-supplied SQL or tenant IDs.
  register("post","/quotes",input(empty,z.object({
    clientId:uuid,propertyId:uuid.nullable().optional(),serviceId:uuid,
    durationMinutes:z.number().int().min(5).max(480),taxRateBps:z.number().int().min(0).max(10000),
    creationKey:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).refine(v=>!v.startsWith("booking_")),
    notes:z.string().max(4000).nullable().optional(),expiresAt:date.nullable().optional(),
  }).strict()),(c,co,i)=>createCatalogueQuote(c,co,i),"business.quote.create",data=>data.quote.id,data=>data.created !== false);
  // Financial extension remains disabled until explicitly activated.
  if(process.env.MULTILINE_QUOTES_ENABLED==="true"){
    const bps = z.number().int().min(0).max(10000);
    register("post","/quotes/multiline",input(empty,z.object({
      clientId:uuid,propertyId:uuid.nullable().optional(),creationKey:z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).refine(v=>!v.startsWith("booking_")),
      notes:z.string().max(4000).nullable().optional(),expiresAt:date.nullable().optional(),discountBps:bps,
      lines:z.array(z.object({id:uuid,serviceId:uuid,durationMinutes:z.number().int().min(5).max(480),quantity:z.number().int().min(1).max(1000000),discountBps:bps,taxBps:bps}).strict()).min(1).max(200),
    }).strict()),(c,co,i)=>createMultilineQuote(c,co,i),"business.quote.create",data=>data.quote.id,data=>data.created !== false);
  }
  const bookingId = z.object({bookingId:z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)}).strict();
  // Exact booking handoff includes contact PII; do not cache this read.
  const handoff = businessHandler({transact,parse:req=>({...checked(bookingId,req.params),...checked(empty,req.query)}),run:(c,co,i)=>readBookingHandoff(c,co,i.bookingId),log:error=>logger.error("[Booking handoff] request failed",error)});
  app.get(prefix+"/bookings/:bookingId/handoff",(_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();},authenticateToken as RequestHandler,handoff as RequestHandler);
  const bookingVersion=z.number().int().min(1).max(2147483647);
  const binding = input(bookingId,z.object({clientId:uuid,propertyId:uuid.nullable().optional(),verified:z.literal(true),expectedVersion:bookingVersion}).strict());
  register("post","/bookings/:bookingId/customer-binding",req=>({...binding(req),actor:req.user.id}),
    async(c,co,{bookingId,actor,...i})=>{
      const result=await bindBookingCustomer(c,co,bookingId,i,actor);
      return result?{...result,companyId:co,bookingId,bookingVersion:i.expectedVersion}:null;
    });
  register("post","/bookings/:bookingId/quote",input(bookingId,z.object({
    clientId:uuid,propertyId:uuid.nullable().optional(),serviceId:uuid,expectedVersion:bookingVersion,
    taxRateBps:z.number().int().min(0).max(10000),
    notes:z.string().max(4000).nullable().optional(),expiresAt:date.nullable().optional(),
  }).strict()),(c,co,{bookingId,...i})=>createQuoteForBooking(c,co,bookingId,i),"business.quote.create",data=>data.quote.id,data=>data.created !== false);
  const quoteListQuery=z.object({
    limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional(),
    offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional(),
  }).strict();
  register("get","/quotes",req=>checked(quoteListQuery,req.query),
    async(c,co,i)=>(await c.query('SELECT '+quoteColumns+' FROM estimates WHERE company_id=$1 ORDER BY updated_at DESC,id DESC LIMIT $2 OFFSET $3',[co,i.limit??100,i.offset??0])).rows);
  register("get","/quotes/:quoteId",req=>({...checked(quoteId,req.params),...checked(empty,req.query)}),
    async(c,co,i)=>(await c.query('SELECT '+quoteColumns+' FROM estimates WHERE company_id=$1 AND id=$2',[co,i.quoteId])).rows[0]??null);
  register("get","/quotes/:quoteId/reissue",req=>({...checked(quoteId,req.params),...checked(empty,req.query)}),
    (c,co,i)=>inspectBookingQuoteReissue(c,co,i.quoteId));
  register("post","/quotes/:quoteId/reissue",input(quoteId,z.object({expectedVersion:z.number().int().min(1).max(2147483647),confirmed:z.literal(true)}).strict()),
    (c,co,i)=>reissueBookingQuote(c,co,i.quoteId,i.expectedVersion),"business.quote.create",data=>data.quote.id,data=>data.created !== false);
  register("patch","/quotes/:quoteId/status",input(quoteId,z.object({status:quoteStatus}).strict()),async(c,co,i)=>{
    const q=await lockQuoteForTransition(c,co,i.quoteId,i.status);
    if(!q)return null;
    const plan=planQuoteTransition(co,q,i.status,q.transactionTime);
    if(!plan){const {transactionTime,...row}=q;return unchangedBusinessRow(row);}
    // 0047 owns sent_at; do not round-trip PostgreSQL microseconds through JS Date.
    return (await c.query('UPDATE estimates SET status=$3,updated_at=now() WHERE company_id=$1 AND id=$2 RETURNING '+quoteColumns,[co,i.quoteId,plan.status])).rows[0]??null;
  },"business.quote.transition");
  register("post","/quotes/:quoteId/job",input(quoteId,z.object({title:z.string().trim().min(1).max(200)}).strict()),(c,co,i)=>createJobWithBookingVisit(c,co,i.quoteId,i.title),"business.job.create",data=>data.id,data=>data.created !== false);
  register("get","/jobs",input(empty),async(c,co)=>(await c.query('SELECT '+jobColumns+' FROM work_orders WHERE company_id=$1 ORDER BY updated_at DESC,id DESC LIMIT 100',[co])).rows);
  register("get","/jobs/:jobId",req=>({...checked(jobId,req.params),...checked(empty,req.query)}),
    async(c,co,i)=>(await c.query('SELECT '+jobColumns+' FROM work_orders WHERE company_id=$1 AND id=$2',[co,i.jobId])).rows[0]??null);
  // Optional financial package activation is explicit; keep default MVP routes unchanged.
  if(process.env.JOB_COST_ASSESSMENTS_ENABLED==="true"){
    const costBucket=z.object({labour:money.nullable(),materials:money.nullable(),equipment:money.nullable(),transport:money.nullable(),overhead:money.nullable(),other:money.nullable()}).strict();
    register("get","/jobs/:jobId/financial-summary",req=>({...checked(jobId,req.params),...checked(empty,req.query)}),(c,co,i)=>getJobFinancialSummary(c,co,i.jobId));
    register("put","/jobs/:jobId/financial-summary",input(jobId,z.object({
      currency:z.string().regex(/^[A-Z]{3}$/),expectedVersion:z.number().int().min(0).max(2147483646),
      estimated:costBucket,actual:costBucket,
    }).strict()),async(c,co,{jobId,...fields})=>{
      const result=await saveJobCosts(c,co,jobId,fields);
      if(result?.conflict)throw new BusinessHttpError(409,"Job costs changed. Reload and reconcile before saving.");
      return result;
    },"business.job.cost_assessment",data=>data.jobId);
  }
  register("patch","/jobs/:jobId/status",input(jobId,z.object({status:jobStatus}).strict()),(c,co,i)=>guardedJobTransition(c,co,i.jobId,i.status,changeWorkOrder,process.env.JOB_INTAKE_ENABLED==="true"),"business.job.transition");
  register("get","/jobs/:jobId/visits",input(jobId),async(c,co,i)=>(await c.query('SELECT '+visitColumns+' FROM visits WHERE company_id=$1 AND work_order_id=$2 ORDER BY scheduled_start,id LIMIT 100',[co,i.jobId])).rows);
  register("get","/jobs/:jobId/visit-page",req=>({...checked(jobId,req.params),...checked(z.object({
    offset:z.string().regex(/^(?:0|[1-9][0-9]{0,5})$/).transform(Number).refine(v=>v<=100000&&v%100===0).optional(),
  }).strict(),req.query)}),(c,co,i)=>getJobVisitPage(c,co,i.jobId,i.offset??0));
  register("post","/jobs/:jobId/visits",input(jobId,z.object({start:date,end:date}).strict()),(c,co,i)=>createJobVisit(c,co,i.jobId,i.start,i.end),"business.visit.create");
  register("patch","/jobs/:jobId/visits/:visitId/assignment",input(visitId,z.object({userId:uuid}).strict()),(c,co,i)=>assignJobVisit(c,co,i.jobId,i.visitId,i.userId),"business.visit.assign");
  register("patch","/jobs/:jobId/visits/:visitId/status",input(visitId,z.object({status:visitStatus,completionNote:z.string().trim().min(1).max(4000).nullable().optional()}).strict()),(c,co,i)=>changeJobVisit(c,co,i.jobId,i.visitId,i.status,i.completionNote??null),"business.visit.transition");
  // The durable runner owns separate transactions for checkpoints and effects.
  // Do not wrap it in the general single-transaction mutation handler.
  const completionChange=z.object({action:z.enum(["run","pause"]),expectedRevision:z.number().int().min(1).max(2147483646).nullable(),planKey:z.string().regex(/^[0-9a-f]{64}$/),confirmed:z.literal(true)}).strict();
  const completionReview=(method:"get"|"post"):RequestHandler=>async(req:AuthRequest,res)=>{
    res.setHeader("Cache-Control","no-store");
    const actor=req.user?.id, co=req.user?.companyId;
    if(typeof actor!=="string"||actor!==req.userId||!actor){res.status(401).json({error:"Authentication required"});return;}
    if(typeof co!=="string"||!uuid.safeParse(co).success){res.status(403).json({error:"Company scope required"});return;}
    try{
      const id=checked(jobId,req.params).jobId.toLowerCase();
      checked(empty,req.query);
      const scope={companyId:co.toLowerCase(),actorUserId:actor,jobId:id};
      const db=pool as unknown as TenantPool;
      let data;
      if(method==="get")data=await getTenantJobCompletionReview(db,scope);
      else{
        const change=checked(completionChange,req.body);
        if(!Object.hasOwn(req.body,"expectedRevision")||change.expectedRevision===undefined)throw new BusinessHttpError(400,"Invalid completion review request");
        data=await changeTenantJobCompletionReview(db,scope,{...change,expectedRevision:change.expectedRevision});
      }
      res.status(200).json({data});
    }catch(error){
      if(error instanceof BusinessHttpError){res.status(error.status).json({error:"Invalid business request"});return;}
      if(error instanceof JobCompletionReviewError){
        const status={forbidden:403,not_found:404,conflict:409,invalid:400}[error.code];
        res.status(status).json({error:status===409?"Completion review changed. Reload before continuing.":status===404?"Record not found":status===403?"Business administrator required":"Invalid completion review request"});return;
      }
      logger.error("[Completion review] request failed",{name:error instanceof Error?error.name:"Error"});
      res.status(503).json({error:"Completion review unavailable. Reload to check recorded receipts before retrying."});
    }
  };
  app.get(prefix+"/jobs/:jobId/completion-review",authenticateToken as RequestHandler,completionReview("get"));
  app.post(prefix+"/jobs/:jobId/completion-review",authenticateToken as RequestHandler,completionReview("post"));
  const invoiceListQuery=z.object({
    limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/).transform(Number).optional(),
    offset:z.string().regex(/^(?:0|[1-9][0-9]{0,4}|100000)$/).transform(Number).optional(),
  }).strict();
  register("get","/invoices",req=>checked(invoiceListQuery,req.query),
    async(c,co,i)=>(await c.query('SELECT '+invoiceColumns+' FROM service_invoices WHERE company_id=$1 ORDER BY updated_at DESC,id DESC LIMIT $2 OFFSET $3',[co,i.limit??100,i.offset??0])).rows);
  register("get","/invoices/:invoiceId",req=>({...checked(invoiceId,req.params),...checked(empty,req.query)}),
    async(c,co,i)=>(await c.query('SELECT '+invoiceColumns+' FROM service_invoices WHERE company_id=$1 AND id=$2',[co,i.invoiceId])).rows[0]??null);
  // Recorded receipts only; read-only, admin-only and company-scoped like the invoice read.
  register("get","/invoices/:invoiceId/payments",req=>({...checked(invoiceId,req.params),...checked(empty,req.query)}),
    (c,co,i)=>listServiceInvoiceReceipts(c,co,i.invoiceId));
  register("get","/invoices/:invoiceId/payment-instructions",req=>({...checked(invoiceId,req.params),...checked(empty,req.query)}),
    (c,co,i)=>readServiceInvoicePaymentInstructions(c,co,i.invoiceId));
  // Customer view link (#1115): the secret is returned once on creation; reads show status only.
  register("get","/invoices/:invoiceId/share-link",req=>({...checked(invoiceId,req.params),...checked(empty,req.query)}),
    (c,co,i)=>readServiceInvoiceShareLink(c,co,i.invoiceId));
  register("post","/invoices/:invoiceId/share-link",input(invoiceId),
    (c,co,i,actor)=>createServiceInvoiceShareLink(c,co,i.invoiceId,actor),"business.invoice.share");
  register("post","/invoices/:invoiceId/share-link/revoke",input(invoiceId),
    (c,co,i,actor)=>revokeServiceInvoiceShareLink(c,co,i.invoiceId,actor),"business.invoice.share_revoke");
  register("get","/payment-methods",req=>checked(empty,req.query),(c,co)=>listServicePaymentMethods(c,co),null,undefined,undefined,"owner");
  register("put","/payment-methods/:method",input(paymentMethodParams,paymentMethodSettings),
    (c,co,{method,...settings},actor)=>replaceServicePaymentMethod(c,co,actor,method,settings),null,undefined,undefined,"owner");
  register("post","/quotes/:quoteId/invoice",input(quoteId,z.object({dueAt:date.nullable().optional()}).strict()),(c,co,i)=>createServiceInvoice(c,co,i.quoteId,i.dueAt??null),"business.invoice.create",data=>data.invoice.id,data=>data.created !== false);
  register("patch","/invoices/:invoiceId/status",input(invoiceId,z.object({action:z.enum(["issue","mark_overdue","void"])}).strict()),(c,co,i)=>changeServiceInvoice(c,co,i.invoiceId,i.action),"business.invoice.transition");
  register("post","/invoices/:invoiceId/payments",input(invoiceId,payment),(c,co,{invoiceId,...p},actor)=>recordServicePayment(c,co,invoiceId,p,actor),"business.payment.record",data=>data.paymentId,data=>data.created !== false);
  register("post","/invoices/:invoiceId/payments/:paymentId/reverse",input(invoicePaymentId,paymentReversal),
    (c,co,{invoiceId,paymentId,...r},actor)=>reverseServicePayment(c,co,invoiceId,paymentId,r,actor),
    "business.payment.reverse",data=>data.reversalId,data=>data.created !== false,"owner");
}
