'use strict';
/**
 * ============================================================
 * © 2025 Titan Zero Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Licensed under the MIT License. See the LICENSE file at the repository root.
 * Copyright (c) Titan Zero.
 * ============================================================
 */

import { Router, Response, type RequestHandler } from "express";
import multer from "multer";
import { RouteContext, AuthRequest } from "./common";
import { ElevenLabsPoolService } from "../services/elevenlabs-pool";
import { BatchCallingService } from "../services/batch-calling";
import { logger } from '../utils/logger';
import { StrictContactCsvError } from "../services/contact-upload-service";
import {holdNativeCampaignProviderAction} from "./native-campaign-dispatch-hold";
import {holdNativeCampaignOperation} from "./native-campaign-core-guard";
import { nativeCampaignHistoryScope } from "./native-campaign-history-scope";
import { canAccessCampaign } from "./campaign-routes-shared";
import { getCompanyScope, CompanyScopeError } from "../middleware/company-scope";
import { validCampaignContactId, CampaignContactRefusal, CampaignContactPlanLimitRefusal } from "../modules/campaigns/native-campaign-contacts";
import { authorizeNativeCampaignContacts, readNativeCampaignContacts, uploadNativeCampaignContacts, LegacyContactsAccessDenied, readNativeCampaignHistory } from "../storage";


/** Large CSV campaigns (100k rows); separate from global 20MB upload limit. */
const CAMPAIGN_CSV_MAX_BYTES = 80 * 1024 * 1024;
const CAMPAIGN_CSV_MIME = new Set([
  "text/csv",
  "text/plain",
  "application/vnd.ms-excel",
]);

const campaignCsvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: CAMPAIGN_CSV_MAX_BYTES, files: 1, fields: 0, parts: 2 },
  fileFilter: (_req, file, cb) => {
    if (CAMPAIGN_CSV_MIME.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`File type ${file.mimetype} is not allowed for contact upload`));
    }
  },
});

function scopeFor(req: AuthRequest) {
  const context=req as AuthRequest & {isTeamMember?:unknown;teamMember?:unknown;adminTeamMember?:unknown};
  if(context.isTeamMember||context.teamMember||context.adminTeamMember||typeof req.userId!=="string"||req.user?.id!==req.userId)
    throw new CampaignContactRefusal(403,"Native company membership required");
  if(!validCampaignContactId(req.params.campaignId))throw new CampaignContactRefusal(404,"Campaign not found");
  return {companyId:getCompanyScope(req),actorId:req.userId,campaignId:req.params.campaignId};
}
function contactFailure(error:unknown,res:Response){
  if(error instanceof CompanyScopeError)return res.status(403).json({error:"Company scope required"});
  if(error instanceof LegacyContactsAccessDenied)return res.status(403).json({error:"Insufficient company permissions"});
  if(error instanceof CampaignContactPlanLimitRefusal)return res.status(403).json({error:error.message,upgradeRequired:error.upgradeRequired,currentContacts:error.currentContacts,maxContacts:error.maxContacts});
  if(error instanceof CampaignContactRefusal)return res.status(error.status).json({error:error.message});
  if(error instanceof StrictContactCsvError)return res.status(400).json({error:error.message});
  logger.error("Campaign contact request failed",error);
  return res.status(500).json({error:"Could not complete campaign contact request"});
}
const noStore:RequestHandler=(_req,res,next)=>{res.setHeader("Cache-Control","private, no-store");next();};
const scopedUploadAccess:RequestHandler=async(req,res,next)=>{
  try{await authorizeNativeCampaignContacts(scopeFor(req as AuthRequest));next();}
  catch(error){contactFailure(error,res);}
};
const checkedCsvUpload:RequestHandler=(req,res,next)=>{
  campaignCsvUpload.single("file")(req,res,error=>{
    if(error instanceof multer.MulterError&&error.code==="LIMIT_FILE_SIZE")return res.status(413).json({error:"CSV exceeds the upload limit"});
    if(error)return res.status(400).json({error:"Invalid CSV upload"});
    next();
  });
};

export function createCampaignContactRoutes(ctx: RouteContext): Router {
  const router = Router();
  const { storage, authenticateToken, campaignExecutor, contactUploadService } = ctx;
  router.get("/api/campaigns/:campaignId/contacts", authenticateToken, noStore, async (req: AuthRequest, res: Response) => {
    try {return res.json(await readNativeCampaignContacts(scopeFor(req)));}
    catch(error){return contactFailure(error,res);}
  });

  // Check current native authority before accepting up to 80 MB; repeat and
  // lock authority, plan, campaign and count inside the transaction after parsing.
  router.post("/api/campaigns/:campaignId/contacts/upload", authenticateToken, noStore, scopedUploadAccess, checkedCsvUpload, async (req: AuthRequest, res: Response) => {
    try {
      const scope=scopeFor(req);
      if(!req.file)return res.status(400).json({error:"No file uploaded"});
      const fileContent=await contactUploadService.readFileContent(req.file);
      if(fileContent.includes("\u0000"))return res.status(400).json({error:"Invalid CSV upload"});
      const parsed=contactUploadService.parseScopedContactsFromCSV(fileContent,scope.campaignId);
      const result=await uploadNativeCampaignContacts(scope,parsed);
      const payload:Record<string,unknown>={count:result.inserted,inserted:result.inserted,failed:result.failed,skippedInvalid:result.skippedInvalid,resultsTruncated:result.resultsTruncated};
      if(!result.resultsTruncated&&result.contacts.length>0)payload.contacts=result.contacts;
      return res.json(payload);
    }catch(error){return contactFailure(error,res);}
  });

  // Get campaign calls
  // Read-only native history: no legacy parent impersonation or raw transcript.
  router.get("/api/campaigns/:campaignId/calls", authenticateToken, noStore, async (req: AuthRequest, res: Response) => {
    try{return res.json(await readNativeCampaignHistory(nativeCampaignHistoryScope(req,req.params.campaignId)));}
    catch(error){return contactFailure(error,res);}
  });

  // Get campaign batch job (campaignId param version)
  router.get("/api/campaigns/:campaignId/batch", authenticateToken, holdNativeCampaignOperation("batch"), async (req: AuthRequest, res: Response) => {
    try {
      const campaign = await storage.getCampaign(req.params.campaignId);
      if (!canAccessCampaign(campaign, req)) {
        return res.status(404).json({ error: "Campaign not found" });
      }

      // Use campaignExecutor.getBatchJobStatus which handles all engines correctly and synthesizes status when needed:
      const batchJob = await campaignExecutor.getBatchJobStatus(req.params.campaignId);
      logger.info(`[Campaign Batch Debug] ID: ${req.params.campaignId}, BatchJob: ${batchJob ? 'present' : 'null'}`);
      if (!batchJob) {
        return res.status(404).json({ error: "Batch job status not available" });
      }

      const stats = BatchCallingService.getBatchStats(batchJob);
      res.json({ batchJob, stats });
    } catch (error: any) {
      logger.error("Get batch job error:", error);
      res.status(500).json({ error: "Failed to get batch job status", details: error?.message || String(error) });
    }
  });

  // Cancel campaign batch job
  router.post("/api/campaigns/:campaignId/batch/cancel", authenticateToken, holdNativeCampaignProviderAction("batch/cancel"), async (req: AuthRequest, res: Response) => {
    try {
      const campaign = await storage.getCampaign(req.params.campaignId);
      if (!campaign || campaign.userId !== req.userId) {
        return res.status(404).json({ error: "Campaign not found" });
      }

      if (!campaign.batchJobId) {
        return res.status(400).json({ error: "No batch job to cancel" });
      }

      if (!campaign.agentId) {
        return res.status(400).json({ error: "Campaign has no agent assigned" });
      }

      const agent = await storage.getAgent(campaign.agentId);
      if (!agent) {
        return res.status(400).json({ error: "Agent not found" });
      }

      const credential = await ElevenLabsPoolService.getCredentialForAgent(agent.id);
      if (!credential) {
        return res.status(500).json({ error: "No credential found for agent" });
      }

      const batchService = new BatchCallingService(credential.apiKey);
      const result = await batchService.cancelBatch(campaign.batchJobId);

      await storage.updateCampaign(campaign.id, {
        status: 'cancelled',
        batchJobStatus: 'cancelled',
      });

      res.json({ success: true, result });
    } catch (error: any) {
      logger.error("Cancel batch job error:", error);
      res.status(500).json({ error: "Failed to cancel batch job" });
    }
  });

  // Retry campaign batch job
  router.post("/api/campaigns/:campaignId/batch/retry", authenticateToken, holdNativeCampaignProviderAction("batch/retry"), async (req: AuthRequest, res: Response) => {
    try {
      const campaign = await storage.getCampaign(req.params.campaignId);
      if (!campaign || campaign.userId !== req.userId) {
        return res.status(404).json({ error: "Campaign not found" });
      }

      if (!campaign.batchJobId) {
        return res.status(400).json({ error: "No batch job to retry" });
      }

      if (!campaign.agentId) {
        return res.status(400).json({ error: "Campaign has no agent assigned" });
      }

      const agent = await storage.getAgent(campaign.agentId);
      if (!agent) {
        return res.status(400).json({ error: "Agent not found" });
      }

      const { isNonElevenLabsBatchJob } = await import('../services/campaign-executor');
      if (isNonElevenLabsBatchJob(campaign.batchJobId) || agent.telephonyProvider === 'openai-sip') {
        await storage.updateCampaign(campaign.id, {
          status: 'running',
          batchJobStatus: 'in_progress',
        });
        return res.json({ success: true, result: { status: 'in_progress' } });
      }

      const credential = await ElevenLabsPoolService.getCredentialForAgent(agent.id);
      if (!credential) {
        return res.status(500).json({ error: "No credential found for agent" });
      }

      const batchService = new BatchCallingService(credential.apiKey);
      const result = await batchService.retryBatch(campaign.batchJobId);

      await storage.updateCampaign(campaign.id, {
        status: 'in-progress',
        batchJobStatus: 'in_progress',
      });

      res.json({ success: true, result });
    } catch (error: any) {
      logger.error("Retry batch job error:", error);
      res.status(500).json({ error: "Failed to retry batch job" });
    }
  });

  // Validate campaign before execution

  return router;
}
