// Split out of public-widget-routes.ts for issue #17 (no route file over about 800 lines). Paths, guards and responses are unchanged.
import { Router, Request, Response, NextFunction } from "express";
import { widgetService } from "./widget-service";
import { widgetStorage } from "./widget-storage";
import { nanoid } from "nanoid";
import { randomBytes } from "crypto";
import { db } from "../../db";
import { creditTransactions, users, calls, agents, appointments, appointmentSettings, elevenLabsCredentials, openaiCredentials } from "@shared/schema";
import { eq, sql, and } from "drizzle-orm";
import { OpenAIPoolService } from "../../engines/plivo/services/openai-pool.service";
import { OpenAIAgentFactory } from "../../engines/plivo/services/openai-agent-factory";
import { ElevenLabsPoolService } from "../../services/elevenlabs-pool";
import { ElevenLabsService } from "../../services/elevenlabs";
import { logger } from "../../utils/logger";
import { storage } from "../../storage";
import { CallInsightsService } from "../../services/call-insights.service";
import { RAGKnowledgeService } from "../../services/rag-knowledge";
import { formatDate } from "date-fns";
import * as chrono from "chrono-node";
import { apiRateLimiter } from "../../middleware/rateLimiter";
import { isWidgetDomainAllowed, widgetRequestDomain } from "./domain-gate";
import type { AgentSelectRow, GetAgentEngineType } from "./public-widget-routes";
import { registerWidgetSessionToolRoutes } from './widget-session-tool-routes';

export function registerWidgetSessionRoutes(router: Router, deps: { getAgentEngineType: GetAgentEngineType }): void {
  const { getAgentEngineType } = deps;
router.post('/widget/session/start', async (req: Request, res: Response) => {
  try {
    const { embedToken, visitorDomain } = req.body ?? {};
    
    if (!embedToken) {
      return res.status(400).json({ error: 'Embed token required' });
    }
    
    const widget = await widgetService.getWidgetByToken(embedToken);
    if (!widget) {
      return res.status(404).json({ error: 'Widget not found' });
    }
    
    if (widget.status !== 'active') {
      return res.status(403).json({ error: 'Widget is not active' });
    }
    
    // The visitorDomain body field is untrusted. Enforce the same browser
    // Origin/Referer domain policy as GET /widget/config/:token, including the
    // no-header case when the widget has a non-empty allowlist. These headers
    // can be spoofed by non-browser clients and are NOT authentication.
    const requestDomain = widgetRequestDomain(req.headers);
    if (!isWidgetDomainAllowed(widget.allowedDomains, requestDomain)) {
      return res.status(403).json({ error: 'Domain not allowed' });
    }
    if (visitorDomain !== undefined && visitorDomain !== null && typeof visitorDomain !== 'string') {
      return res.status(400).json({ error: 'Invalid visitor domain' });
    }
    const claimedDomain = typeof visitorDomain === 'string' ? visitorDomain.trim() : '';
    if (claimedDomain && !widgetService.validateDomain(widget, claimedDomain)) {
      return res.status(403).json({ error: 'Domain not allowed' });
    }
    
    const businessHours = widgetService.checkBusinessHours(widget);
    if (!businessHours.isOpen) {
      return res.status(403).json({ error: 'Outside business hours', message: widget.offlineMessage });
    }
    
    const creditCheck = await widgetService.checkUserCredits(widget.userId, 1);
    if (!creditCheck.hasCredits) {
      return res.status(403).json({ error: 'Insufficient credits', message: widget.lowCreditsMessage });
    }
    
    const concurrentCheck = await widgetService.checkConcurrentCallLimit(widget.id);
    if (!concurrentCheck.allowed) {
      return res.status(429).json({ error: 'Too many concurrent calls', message: 'Please try again in a moment' });
    }
    
    // Get visitor IP for cooldown check. req.ip honours the app's trust proxy setting
    // (TRUST_PROXY), so a client cannot pick its own cooldown bucket with X-Forwarded-For.
    const visitorIp = req.ip || req.socket.remoteAddress || '';
    const cleanedIp = typeof visitorIp === 'string' ? visitorIp.trim() : '';
    
    // Check cooldown period for this IP
    const cooldownCheck = await widgetService.checkCooldown(widget.id, cleanedIp);
    if (!cooldownCheck.allowed) {
      const remainingMinutes = Math.ceil(cooldownCheck.remainingSeconds / 60);
      return res.status(429).json({ 
        error: 'Cooldown period active', 
        message: `Please wait ${remainingMinutes} minute${remainingMinutes > 1 ? 's' : ''} before starting another call`,
        remainingSeconds: cooldownCheck.remainingSeconds
      });
    }
    
    // Determine engine type
    const { engine } = await getAgentEngineType(widget.agentId);
    
    const sessionToken = `ws_${nanoid(32)}`;
    
    const session = await widgetStorage.createSession({
      widgetId: widget.id,
      userId: widget.userId,
      companyId: widget.companyId ?? null,
      createdAt: new Date(),
      sessionToken,
      visitorIp: cleanedIp,
      visitorDomain: requestDomain || claimedDomain || null,
      status: 'pending',
    });
    
    res.json({
      sessionId: session.id,
      sessionToken,
      maxDuration: widget.maxCallDuration,
      engine: engine === 'none' ? 'openai' : engine,
    });
  } catch (error) {
    logger.error('Error starting widget session:', error);
    res.status(500).json({ error: 'Failed to start session' });
  }
});

router.post('/widget/session/:sessionId/connect', async (req: Request, res: Response) => {
  try {
    const { sessionToken } = req.body;
    const session = await widgetStorage.getSessionById(req.params.sessionId);
    
    if (!session || session.sessionToken !== sessionToken) {
      return res.status(404).json({ error: 'Session not found' });
    }
    
    if (session.status !== 'pending') {
      return res.status(400).json({ error: 'Session already started' });
    }
    
    await widgetStorage.updateSession(session.id, {
      status: 'connecting',
      startedAt: new Date(),
    });
    
    const widget = await widgetStorage.getWidgetById(session.widgetId);
    if (!widget) {
      return res.status(404).json({ error: 'Widget not found' });
    }
    
    // Determine engine type
    const { engine } = await getAgentEngineType(widget.agentId);
    
    res.json({
      success: true,
      widgetId: widget.id,
      agentId: widget.agentId,
      agentType: widget.agentType,
      engine: engine === 'none' ? 'openai' : engine,
    });
  } catch (error) {
    logger.error('Error connecting session:', error);
    res.status(500).json({ error: 'Failed to connect session' });
  }
});

router.post('/widget/session/:sessionId/end', async (req: Request, res: Response) => {
  try {
    const { sessionToken, duration, transcript, sentiment, conversationId } = req.body;
    const session = await widgetStorage.getSessionById(req.params.sessionId);
    
    if (!session || session.sessionToken !== sessionToken) {
      return res.status(404).json({ error: 'Session not found' });
    }
    
    // Check if session is already completed (idempotency check)
    if (session.status === 'completed') {
      logger.warn(`[Widget] Session ${session.id} already completed, skipping duplicate end request`);
      return res.json({ success: true, alreadyEnded: true });
    }
    
    // Company comes from the owning widget row. Checked before any side effect (session completion,
    // credit deduction) so a refusal leaves no partial state. Fail closed.
    const ownerWidget = await widgetStorage.getWidgetById(session.widgetId);
    const companyId: string | null = ownerWidget?.companyId ?? null;
    if (!companyId) {
      logger.warn(`[Widget] Refusing session end for ${session.id}: owning widget has no company_id`);
      return res.status(403).json({ error: 'Forbidden' });
    }

    const durationSeconds = duration || 0;
    const durationMinutes = Math.ceil(durationSeconds / 60);
    const creditsUsed = durationMinutes;
    
    // Use atomic update with returning to handle race conditions
    // Only proceed if we successfully transition from non-completed to completed
    const updateResult = await db.execute(sql`
      UPDATE widget_call_sessions 
      SET status = 'completed', 
          duration = ${durationSeconds}, 
          credits_used = ${creditsUsed}, 
          transcript = ${transcript || null}, 
          sentiment = ${sentiment || null}, 
          ended_at = NOW()
      WHERE id = ${session.id} AND status != 'completed'
      RETURNING id
    `);
    
    // If no rows updated, another request already completed the session
    if (!updateResult.rows || updateResult.rows.length === 0) {
      logger.info(`[Widget] Session ${session.id} was completed by concurrent request, skipping`);
      return res.json({ success: true, alreadyEnded: true });
    }
    
    const widget = await widgetStorage.getWidgetById(session.widgetId);
    if (widget && creditsUsed > 0) {
      // Use INSERT ... ON CONFLICT DO NOTHING for idempotent credit transaction
      // The partial unique index has WHERE (reference IS NOT NULL), so we use column syntax
      const insertResult = await db.execute(sql`
        INSERT INTO credit_transactions (id, user_id, type, amount, description, reference, widget_id, created_at)
        VALUES (gen_random_uuid(), ${session.userId}, 'widget_call', ${-creditsUsed}, 
                ${'Widget call: ' + widget.name}, ${session.id}, ${widget.id}, NOW())
        ON CONFLICT (user_id, reference) WHERE reference IS NOT NULL DO NOTHING
        RETURNING id
      `);
      
      // Only deduct credits if we successfully inserted the transaction
      if (insertResult.rows && insertResult.rows.length > 0) {
        await db.update(users)
          .set({ credits: sql`GREATEST(${users.credits} - ${creditsUsed}, 0)` })
          .where(eq(users.id, session.userId));
      } else {
        logger.warn(`[Widget] Credit transaction already exists for session ${session.id}, skipping credit deduction`);
      }
      
      // Create call record with agent reference if available
      const { engine, agent } = await getAgentEngineType(widget.agentId);
      
      // Determine the engine type to know where recording comes from
      const actualEngine = engine === 'none' ? 'openai' : engine;
      
      // Generate AI insights if transcript is available (especially for OpenAI widget calls)
      let aiSummary: string | null = null;
      let classification: string | null = null;
      let analyzedSentiment: string | null = sentiment || null;
      
      if (transcript && transcript.trim().length > 0) {
        try {
          logger.info(`[Widget] Generating AI insights for session ${session.id}`);
          
          // Get OpenAI API key from database (env var fallback is handled by service)
          let openaiApiKey: string | undefined;
          try {
            const [anyCredential] = await db
              .select()
              .from(openaiCredentials)
              .where(eq(openaiCredentials.isActive, true))
              .limit(1);
            if (anyCredential?.apiKey) {
              openaiApiKey = anyCredential.apiKey;
            }
          } catch (credError) {
            logger.warn('[Widget] Could not fetch OpenAI credential from database:', credError);
          }
          
          const insights = await CallInsightsService.analyzeTranscript(
            transcript,
            {
              callId: session.id,
              agentName: agent?.name || widget.name,
              duration: durationSeconds,
            },
            openaiApiKey
          );
          
          if (insights) {
            aiSummary = insights.aiSummary;
            classification = insights.classification;
            analyzedSentiment = insights.sentiment;
            logger.info(`[Widget] AI insights generated: classification=${classification}, sentiment=${analyzedSentiment}`);
          }
        } catch (insightError) {
          logger.error('[Widget] Failed to generate AI insights:', insightError);
        }
      }
      
      // Check if call record already exists for this session (additional idempotency)
      const existingCall = await db.execute(
        sql`SELECT id FROM calls WHERE metadata->>'sessionId' = ${session.id} LIMIT 1`
      );
      
      if (!existingCall.rows || existingCall.rows.length === 0) {
        await db.insert(calls).values({
          userId: session.userId,
          companyId,
          widgetId: widget.id,
          status: 'completed',
          callDirection: 'incoming',
          duration: durationSeconds,
          transcript: transcript || null,
          sentiment: analyzedSentiment,
          aiSummary: aiSummary,
          classification: classification,
          startedAt: session.startedAt,
          endedAt: new Date(),
          // Set elevenLabsConversationId for ElevenLabs calls so RecordingService can fetch recordings
          elevenLabsConversationId: actualEngine === 'elevenlabs' && conversationId ? conversationId : null,
          metadata: {
            source: 'widget',
            engine: actualEngine,
            sessionId: session.id,
            conversationId: conversationId || null,
            agentId: widget.agentId || null,
            widgetName: widget.name || null,
          },
        });
        
        await widgetStorage.incrementWidgetStats(widget.id, durationMinutes);
      } else {
        logger.warn(`[Widget] Call record already exists for session ${session.id}, skipping`);
      }
      
      if (actualEngine === 'elevenlabs' && conversationId && (!transcript || transcript.trim().length === 0)) {
        setImmediate(() => {
          setTimeout(async () => {
            try {
              logger.info(`[Widget] Fetching ElevenLabs conversation details for session ${session.id} (conversationId: ${conversationId})`);
              
              let credential = null;
              if (agent?.elevenLabsCredentialId) {
                credential = await ElevenLabsPoolService.getCredentialById(agent.elevenLabsCredentialId);
              }
              if (!credential) {
                credential = await ElevenLabsPoolService.getLeastLoadedCredential();
              }
              if (!credential) {
                logger.warn(`[Widget] No ElevenLabs credential available to fetch conversation details`);
                return;
              }
              
              const elService = new ElevenLabsService(credential.apiKey);
              const conversationDetails = await elService.getConversationDetails(conversationId);
              
              const transcriptText = conversationDetails.transcript?.map((entry: { role: string; time_in_call_secs: number; message: string }) =>
                `${entry.role.toUpperCase()} (${entry.time_in_call_secs}s): ${entry.message}`
              ).join('\n') || '';
              
              const elAiSummary = typeof conversationDetails.analysis === 'string'
                ? conversationDetails.analysis
                : (conversationDetails.analysis?.transcript_summary || conversationDetails.analysis?.summary || null);
              
              if (transcriptText || elAiSummary || conversationDetails.call_duration_secs) {
                await db.execute(sql`
                  UPDATE calls
                  SET transcript = COALESCE(NULLIF(transcript, ''), ${transcriptText || null}),
                      ai_summary = COALESCE(ai_summary, ${elAiSummary || null}),
                      duration = COALESCE(duration, ${conversationDetails.call_duration_secs || null})
                  WHERE elevenlabs_conversation_id = ${conversationId}
                `);
                logger.info(`[Widget] Updated call record with ElevenLabs transcript/summary for session ${session.id}`);
              } else {
                logger.info(`[Widget] No transcript/summary available from ElevenLabs yet for session ${session.id}`);
              }
            } catch (fetchError: unknown) {
              logger.warn(`[Widget] Failed to fetch ElevenLabs conversation details (non-fatal):`, (fetchError as { message?: string } | null)?.message || fetchError);
            }
          }, 5000);
        });
      }
    }
    
    res.json({ success: true, creditsUsed });
  } catch (error) {
    logger.error('Error ending session:', error);
    res.status(500).json({ error: 'Failed to end session' });
  }
});

router.post('/widget/session/:sessionId/heartbeat', async (req: Request, res: Response) => {
  try {
    const { sessionToken } = req.body;
    const session = await widgetStorage.getSessionById(req.params.sessionId);
    
    if (!session || session.sessionToken !== sessionToken) {
      return res.status(404).json({ error: 'Session not found' });
    }
    
    if (session.status === 'pending') {
      await widgetStorage.updateSession(session.id, { status: 'active' });
    }
    
    const widget = await widgetStorage.getWidgetById(session.widgetId);
    if (!widget) {
      return res.status(404).json({ error: 'Widget not found' });
    }
    
    const creditCheck = await widgetService.checkUserCredits(widget.userId, 1);
    
    res.json({
      continue: creditCheck.hasCredits,
      remainingCredits: creditCheck.credits,
    });
  } catch (error) {
    logger.error('Error processing heartbeat:', error);
    res.status(500).json({ error: 'Failed to process heartbeat' });
  }
});
}
