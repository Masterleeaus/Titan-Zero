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
// Split out of analytics-routes.ts for issue #17; retired legacy call analytics endpoints are held below.
import { Router, Response } from "express";
import { RouteContext, AuthRequest } from "./common";
import { calls, agents, incomingConnections, sipCalls } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import * as fs from "fs";
import { ElevenLabsService } from "../services/elevenlabs";
import { ElevenLabsPoolService } from "../services/elevenlabs-pool";
import { getTwilioClient } from "../services/twilio-connector";
import { fetchElevenLabsConversation } from "./webhook-routes";
import { mountLegacyAnalyticsHold } from "./core/legacy-analytics-hold.ts";
import { logger } from '../utils/logger';
import { mountLegacyDashboardHold } from './core/legacy-dashboard-hold';

export function registerAnalyticsReportRoutes(router: Router, ctx: RouteContext): void {
  const { db, storage, authenticateToken, authenticateHybrid, recordingService, elevenLabsService } = ctx;
  // Sync missing call recordings from Twilio AND ElevenLabs
  router.post("/api/calls/sync-recordings", authenticateHybrid, async (req: AuthRequest, res: Response) => {
    try {
      logger.info(`🎙️ [User ${req.userId}] Starting recording sync...`);
      
      const userCalls = await storage.getUserCallsWithDetails(req.userId!);
      
      const twilioCalls = userCalls.filter(
        call => call.twilioSid && !call.recordingUrl && (call.status === 'completed' || call.status === 'answered')
      );
      
      const elevenLabsCalls = userCalls.filter(
        call => call.elevenLabsConversationId && 
          (!call.transcript || !call.aiSummary || !call.duration) && 
          (call.status === 'completed' || call.status === 'answered' || call.status === 'ended')
      );
      
      logger.info(`📊 Found ${twilioCalls.length} Twilio calls without recordings for user ${req.userId}`);
      logger.warn(`📊 Found ${elevenLabsCalls.length} ElevenLabs calls missing metadata for user ${req.userId}`);
      
      let successCount = 0;
      let failCount = 0;
      const errors: string[] = [];
      
      // Sync Twilio recordings
      if (twilioCalls.length > 0) {
        try {
          const twilioClient = await getTwilioClient();
          
          for (const call of twilioCalls) {
            try {
              logger.info(`🔍 [Twilio] Fetching recordings for call ${call.id} (Twilio SID: ${call.twilioSid})`);
              
              const recordings = await twilioClient.recordings.list({
                callSid: call.twilioSid!,
                limit: 1
              });
              
              if (recordings.length > 0) {
                const recording = recordings[0];
                const recordingUrl = `https://api.twilio.com${recording.uri.replace('.json', '')}`;
                
                logger.info(`✅ [Twilio] Found recording: ${recordingUrl}`);
                
                await db
                  .update(calls)
                  .set({
                    recordingUrl,
                    duration: recording.duration ? parseInt(recording.duration, 10) : call.duration
                  })
                  .where(eq(calls.id, call.id));
                
                successCount++;
              } else {
                logger.warn(`⚠️  [Twilio] No recording found for call ${call.id}`);
                failCount++;
                errors.push(`[Twilio] No recording for call ${call.id}`);
              }
            } catch (error: any) {
              logger.error(`❌ [Twilio] Error for call ${call.id}:`, error.message);
              failCount++;
              errors.push(`[Twilio] Call ${call.id}: ${error.message}`);
            }
          }
        } catch (twilioError: any) {
          logger.error(`❌ [Twilio] Failed to get client:`, twilioError.message);
          errors.push(`[Twilio] Client error: ${twilioError.message}`);
        }
      }
      
      // Sync ElevenLabs recordings
      if (elevenLabsCalls.length > 0) {
        for (const call of elevenLabsCalls) {
          try {
            logger.info(`🔍 [ElevenLabs] Fetching conversation details for call ${call.id} (Conversation: ${call.elevenLabsConversationId})`);
            
            let elService = elevenLabsService;
            
            if (call.incomingConnectionId) {
              const [connection] = await db
                .select({
                  agentCredentialId: agents.elevenLabsCredentialId
                })
                .from(incomingConnections)
                .leftJoin(agents, eq(incomingConnections.agentId, agents.id))
                .where(eq(incomingConnections.id, call.incomingConnectionId))
                .limit(1);
              
              if (connection?.agentCredentialId) {
                const credential = await ElevenLabsPoolService.getCredentialById(connection.agentCredentialId);
                if (credential) {
                  elService = new ElevenLabsService(credential.apiKey);
                }
              }
            }
            
            const conversationDetails = await elService.getConversationDetails(call.elevenLabsConversationId!);
            
            if (conversationDetails) {
              const updates: any = {};
              
              if (conversationDetails.transcript && !call.transcript) {
                updates.transcript = conversationDetails.transcript;
                logger.info(`✅ [ElevenLabs] Found transcript`);
              }
              
              if (conversationDetails.metadata?.call_duration_secs && !call.duration) {
                updates.duration = Math.ceil(conversationDetails.metadata.call_duration_secs);
              }
              
              if (conversationDetails.analysis && !call.aiSummary) {
                updates.aiSummary = typeof conversationDetails.analysis === 'string' 
                  ? conversationDetails.analysis 
                  : JSON.stringify(conversationDetails.analysis);
              }
              
              if (call.status === 'initiated') {
                updates.status = conversationDetails.status === 'done' ? 'completed' : 'ended';
              }
              
              if (Object.keys(updates).length > 0) {
                await db
                  .update(calls)
                  .set(updates)
                  .where(eq(calls.id, call.id));
                
                successCount++;
                logger.info(`✅ [ElevenLabs] Updated call ${call.id} with ${Object.keys(updates).length} field(s)`);
              } else {
                logger.warn(`⚠️  [ElevenLabs] No new data found for call ${call.id}`);
                failCount++;
              }
            } else {
              logger.warn(`⚠️  [ElevenLabs] No conversation details for call ${call.id}`);
              failCount++;
              errors.push(`[ElevenLabs] No data for call ${call.id}`);
            }
          } catch (error: any) {
            logger.error(`❌ [ElevenLabs] Error for call ${call.id}:`, error.message);
            failCount++;
            errors.push(`[ElevenLabs] Call ${call.id}: ${error.message}`);
          }
        }
      }
      
      // Sync SIP ElevenLabs calls (from sip_calls table)
      const sipElevenLabsCalls = userCalls.filter(
        call => call.engine === 'elevenlabs-sip' && 
          call.elevenlabsConversationId &&
          (!call.transcript || !call.aiSummary || !call.duration) && 
          (call.status === 'completed' || call.status === 'answered' || call.status === 'ended')
      );
      
      logger.warn(`📊 Found ${sipElevenLabsCalls.length} SIP ElevenLabs calls missing metadata for user ${req.userId}`);
      
      if (sipElevenLabsCalls.length > 0) {
        for (const call of sipElevenLabsCalls) {
          try {
            logger.info(`🔍 [SIP ElevenLabs] Fetching conversation details for call ${call.id} (Conversation: ${call.elevenlabsConversationId})`);
            
            let elService = elevenLabsService;
            
            if (call.agentId) {
              const [agent] = await db
                .select()
                .from(agents)
                .where(eq(agents.id, call.agentId))
                .limit(1);
              
              if (agent?.elevenLabsCredentialId) {
                const credential = await ElevenLabsPoolService.getCredentialById(agent.elevenLabsCredentialId);
                if (credential) {
                  elService = new ElevenLabsService(credential.apiKey);
                }
              }
            }
            
            const conversationDetails = await elService.getConversationDetails(call.elevenlabsConversationId!);
            
            if (conversationDetails) {
              const updates: any = {};
              
              if (conversationDetails.transcript && !call.transcript) {
                const transcriptText = conversationDetails.transcript.map((entry: any) => 
                  `${entry.role.toUpperCase()} (${entry.time_in_call_secs}s): ${entry.message}`
                ).join('\n');
                updates.transcript = transcriptText;
                logger.info(`✅ [SIP ElevenLabs] Found transcript`);
              }
              
              const callDuration = conversationDetails.call_duration_secs || conversationDetails.metadata?.call_duration_secs;
              if (callDuration && !call.duration) {
                updates.durationSeconds = Math.ceil(callDuration);
              }
              
              if (conversationDetails.analysis && !call.aiSummary) {
                updates.aiSummary = typeof conversationDetails.analysis === 'string' 
                  ? conversationDetails.analysis 
                  : (conversationDetails.analysis.summary || JSON.stringify(conversationDetails.analysis));
              }
              
              if (conversationDetails.recording_url && !call.recordingUrl) {
                updates.recordingUrl = conversationDetails.recording_url;
              }
              
              if (call.status === 'initiated') {
                updates.status = conversationDetails.status === 'done' ? 'completed' : 'ended';
              }
              
              if (Object.keys(updates).length > 0) {
                await db
                  .update(sipCalls)
                  .set(updates)
                  .where(eq(sipCalls.id, call.id));
                
                successCount++;
                logger.info(`✅ [SIP ElevenLabs] Updated call ${call.id} with ${Object.keys(updates).length} field(s)`);
              } else {
                logger.warn(`⚠️  [SIP ElevenLabs] No new data found for call ${call.id}`);
                failCount++;
              }
            } else {
              logger.warn(`⚠️  [SIP ElevenLabs] No conversation details for call ${call.id}`);
              failCount++;
              errors.push(`[SIP ElevenLabs] No data for call ${call.id}`);
            }
          } catch (error: any) {
            logger.error(`❌ [SIP ElevenLabs] Error for call ${call.id}:`, error.message);
            failCount++;
            errors.push(`[SIP ElevenLabs] Call ${call.id}: ${error.message}`);
          }
        }
      }
      
      const summary = {
        total: twilioCalls.length + elevenLabsCalls.length + sipElevenLabsCalls.length,
        twilioCalls: twilioCalls.length,
        elevenLabsCalls: elevenLabsCalls.length,
        sipElevenLabsCalls: sipElevenLabsCalls.length,
        success: successCount,
        failed: failCount,
        errors: errors.length > 0 ? errors : undefined
      };
      
      logger.info(`✅ [User ${req.userId}] Recording sync complete:`, summary);
      
      res.json(summary);
    } catch (error: any) {
      logger.error('❌ [User] Error syncing recordings:', error);
      res.status(500).json({ error: 'Failed to sync recordings' });
    }
  });

  // ElevenLabs conversation fetch
  router.post("/api/calls/:callId/fetch-conversation", authenticateToken, fetchElevenLabsConversation);

  // The retired user-wide dashboard cannot return cross-company history.
  mountLegacyDashboardHold(router, authenticateToken);
  
  // Legacy user-wide analytics/PDF export are held until native company-scoped reporting is available.
  mountLegacyAnalyticsHold(router, authenticateToken);
}
