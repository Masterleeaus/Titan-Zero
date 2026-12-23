// Split out of public-widget-routes.ts for issue #17 (no route file over about 800 lines). Paths, guards and responses are unchanged.
import { Router, Request, Response, NextFunction } from "express";
import { widgetService } from "./widget-service";
import { widgetStorage } from "./widget-storage";
import { nanoid } from "nanoid";
import { db } from "../../db";
import { creditTransactions, users, calls, agents, elevenLabsCredentials, openaiCredentials } from "@shared/schema";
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
import { bookWidgetAppointment } from './widget-canonical-booking.ts';

export function registerWidgetSessionToolRoutes(router: Router, deps: { getAgentEngineType: GetAgentEngineType }): void {
  const { getAgentEngineType } = deps;
router.post('/widget/session/:sessionId/ephemeral-token', async (req: Request, res: Response) => {
  try {
    const { sessionToken } = req.body;
    const session = await widgetStorage.getSessionById(req.params.sessionId);
    
    if (!session || session.sessionToken !== sessionToken) {
      return res.status(404).json({ error: 'Session not found' });
    }
    
    if (session.status !== 'pending' && session.status !== 'active' && session.status !== 'connecting') {
      return res.status(400).json({ error: 'Session expired or completed' });
    }
    
    const widget = await widgetStorage.getWidgetById(session.widgetId);
    if (!widget) {
      return res.status(404).json({ error: 'Widget not found' });
    }
    
    // Determine engine type based on agent configuration
    const { engine, agent } = await getAgentEngineType(widget.agentId);
    
    // ========== ELEVENLABS PATH ==========
    if (engine === 'elevenlabs' && agent?.elevenLabsAgentId) {
      logger.info(`[Widget] Using ElevenLabs engine for agent ${agent.name} (${agent.elevenLabsAgentId})`);
      
      // Get ElevenLabs credential
      let credential = null;
      if (agent.elevenLabsCredentialId) {
        credential = await ElevenLabsPoolService.getCredentialById(agent.elevenLabsCredentialId);
      }
      if (!credential) {
        credential = await ElevenLabsPoolService.getLeastLoadedCredential();
      }
      
      if (!credential) {
        return res.status(503).json({ error: 'ElevenLabs service unavailable. Please try again later.' });
      }
      
      // Create ElevenLabs service with the credential
      const elevenLabsService = new ElevenLabsService(credential.apiKey);
      
      try {
        // Get signed URL for WebSocket connection
        const wsAuth = await elevenLabsService.getConversationWebSocketAuth(agent.elevenLabsAgentId);
        
        if (!wsAuth.signed_url) {
          throw new Error('Failed to get signed URL from ElevenLabs');
        }
        
        logger.info(`[Widget] ElevenLabs signed URL obtained for agent ${agent.elevenLabsAgentId}`);
        
        await widgetStorage.updateSession(session.id, {
          status: 'active',
          startedAt: new Date(),
        });
        
        // Return ElevenLabs response format
        res.json({
          engine: 'elevenlabs',
          signed_url: wsAuth.signed_url,
          agent_id: agent.elevenLabsAgentId,
          maxDuration: widget.maxCallDuration,
          appointmentBookingEnabled: (agent as AgentSelectRow).appointmentBookingEnabled || widget.appointmentBookingEnabled || false,
          language: agent.language || 'en',
        });
        
      } catch (elevenLabsError: unknown) {
        logger.error('[Widget] ElevenLabs signed URL error:', elevenLabsError);
        return res.status(500).json({ error: 'Failed to connect to ElevenLabs. Please try again.' });
      }
      
      return;
    }
    
    // ========== CUSTOM VOICE ENGINE PATH ==========
    if (engine === 'custom-voice-engine' && agent) {
      logger.info(`[Widget] Using Custom Voice Engine for agent ${agent.name}`);
      
      try {
        // Pre-create the session in ve_sessions table so that the websocket handler finds it
        await db.execute(sql`
          INSERT INTO ve_sessions (
            id, user_id, agent_id, from_number, to_number, direction, status, channel_uuid
          ) VALUES (
            ${session.id}, ${widget.userId}, ${agent.id}, 'WebWidget', 'Front Desk', 'inbound', 'initializing', ${session.id}
          )
          ON CONFLICT (id) DO UPDATE SET
            status = 'initializing',
            updated_at = NOW()
        `);
        
        await widgetStorage.updateSession(session.id, {
          status: 'active',
          startedAt: new Date(),
        });
        
        const host = req.get('host') || 'localhost';
        const protocol = req.secure ? 'wss' : 'ws';
        const wsUrl = `${protocol}://${host}/voice-engine/audio/${session.id}?client=widget`;
        
        res.json({
          engine: 'custom-voice-engine',
          ws_url: wsUrl,
          sessionId: session.id,
          maxDuration: widget.maxCallDuration,
          appointmentBookingEnabled: (agent as AgentSelectRow).appointmentBookingEnabled || widget.appointmentBookingEnabled || false,
          language: agent.language || 'en',
        });
      } catch (cveError: unknown) {
        logger.error('[Widget] Custom Voice Engine session setup error:', cveError);
        return res.status(500).json({ error: 'Failed to connect to Custom Voice Engine. Please try again.' });
      }
      
      return;
    }
    
    // ========== OPENAI PATH ==========
    logger.info(`[Widget] Using OpenAI engine${agent ? ` for agent ${agent.name}` : ' (no agent)'}`);
    
    const credential = await OpenAIPoolService.getAvailableCredential();
    if (!credential) {
      return res.status(503).json({ error: 'AI service unavailable. Please try again later.' });
    }
    
    let systemPrompt = widget.welcomeMessage || 'Hello! How can I help you today?';
    let voice = 'alloy';
    let agentAppointmentBookingEnabled = false;
    let knowledgeBaseIds: string[] = [];
    
    if (agent) {
      systemPrompt = agent.systemPrompt || systemPrompt;
      voice = agent.openaiVoice || voice;
      agentAppointmentBookingEnabled = (agent as AgentSelectRow).appointmentBookingEnabled || false;
      knowledgeBaseIds = agent.knowledgeBaseIds || [];
    }
    
    const appointmentEnabled = widget.appointmentBookingEnabled || agentAppointmentBookingEnabled;
    const tools: Array<Record<string, unknown>> = [];
    
    if (appointmentEnabled) {
      tools.push({
        type: 'function',
        name: 'book_appointment',
        description: 'Books an appointment for the caller. Call this when the user wants to schedule an appointment. Collect their name, phone number, email (optional), preferred date/time, and reason for the appointment.',
        parameters: {
          type: 'object',
          properties: {
            customerName: {
              type: 'string',
              description: 'Full name of the person booking the appointment'
            },
            customerPhone: {
              type: 'string',
              description: 'Phone number to contact the customer'
            },
            customerEmail: {
              type: 'string',
              description: 'Email address (optional)'
            },
            appointmentDate: {
              type: 'string',
              description: 'Preferred date for the appointment in YYYY-MM-DD format'
            },
            appointmentTime: {
              type: 'string',
              description: 'Preferred time in HH:MM format (24-hour)'
            },
            notes: {
              type: 'string',
              description: 'Reason for appointment or additional notes'
            }
          },
          required: ['customerName', 'customerPhone', 'appointmentDate', 'appointmentTime']
        }
      });
      
      systemPrompt += '\n\nIMPORTANT: You have the ability to book appointments. When a user expresses interest in booking an appointment, you MUST collect ALL of the following information before calling the book_appointment function:\n1. Their full name (ask: "May I have your full name please?")\n2. Their phone number (ask: "What phone number can we reach you at?")\n3. Their preferred date (ask: "What date works best for you?" - convert to YYYY-MM-DD format)\n4. Their preferred time (ask: "What time would you prefer?" - convert to HH:MM 24-hour format)\n5. Optionally their email and reason for the appointment\n\nDo NOT call the book_appointment function until you have confirmed all required details (name, phone, date, time). Once you have all the information, call the book_appointment function to complete the booking and confirm the appointment details with the caller.';
    }
    
    // Add knowledge base lookup tool if agent has knowledge bases
    if (knowledgeBaseIds.length > 0) {
      tools.push({
        type: 'function',
        name: 'lookup_knowledge_base',
        description: 'Search the knowledge base for relevant information to answer user questions. Use this when you need facts, policies, product details, or any information that might be stored.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'The search query to find relevant information. Be specific and include key terms.'
            }
          },
          required: ['query']
        }
      });
    }
    
    const modelMapping: Record<string, string> = {
      'gpt-realtime-1.5': 'gpt-realtime-1.5',
      'gpt-realtime': 'gpt-realtime',
      'gpt-realtime-mini': 'gpt-realtime-mini',
      'gpt-4o-realtime-preview': 'gpt-realtime-1.5',
      'gpt-4o-mini-realtime-preview': 'gpt-realtime-mini',
      'gpt-4o-realtime': 'gpt-realtime-1.5',
      'gpt-4o-mini-realtime': 'gpt-realtime-mini',
      'gpt-4o-realtime-preview-2024-12-17': 'gpt-realtime-1.5',
      'gpt-4o-mini-realtime-preview-2024-12-17': 'gpt-realtime-mini',
    };
    const rawModel = String(agent?.openaiModel || 'gpt-realtime-1.5');
    const openaiModel = modelMapping[rawModel] || rawModel;
    
    const sessionConfig: Record<string, unknown> = {
      type: 'realtime',
      model: openaiModel,
      instructions: systemPrompt,
      audio: {
        output: {
          voice,
        },
        input: {
          turn_detection: {
            type: 'server_vad',
            threshold: 0.5,
            prefix_padding_ms: 300,
            silence_duration_ms: 500,
          },
          transcription: {
            model: 'whisper-1',
          },
        },
      },
    };
    
    if (tools.length > 0) {
      sessionConfig.tools = tools;
    }
    
    const ephemeralResponse = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${credential.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ session: sessionConfig }),
    });
    
    if (!ephemeralResponse.ok) {
      const errorData = await ephemeralResponse.text();
      logger.error('[Widget] OpenAI Realtime API Error:', { status: ephemeralResponse.status, statusText: ephemeralResponse.statusText, model: openaiModel });
      
      let userMessage = 'Failed to initialize AI session';
      try {
        const parsed = JSON.parse(errorData);
        if (parsed.error?.message) {
          if (parsed.error.message.includes('does not exist') || parsed.error.message.includes('not found')) {
            userMessage = 'OpenAI Realtime API access not available. Please check your API key permissions.';
          } else if (parsed.error.message.includes('quota') || parsed.error.message.includes('rate')) {
            userMessage = 'AI service is temporarily busy. Please try again in a moment.';
          } else if (parsed.error.message.includes('invalid') || parsed.error.message.includes('unauthorized')) {
            userMessage = 'AI service authentication failed. Please contact support.';
          }
        }
      } catch {
        logger.warn('OpenAI Realtime error body is not JSON; default message used', { status: ephemeralResponse.status, credentialId: credential.id }, 'PublicWidget');
      }

      return res.status(500).json({ error: userMessage });
    }
    
    const tokenData = await ephemeralResponse.json();
    logger.info('[Widget] OpenAI Realtime client_secrets response:', { status: ephemeralResponse.status, id: tokenData?.id ?? tokenData?.session?.id });
    
    await widgetStorage.updateSession(session.id, {
      status: 'active',
      startedAt: new Date(),
    });
    
    res.json({
      engine: 'openai',
      client_secret: tokenData.client_secret?.value || tokenData.value || tokenData.client_secret,
      model: openaiModel,
      maxDuration: widget.maxCallDuration,
      appointmentBookingEnabled: appointmentEnabled,
    });
  } catch (error) {
    logger.error('Error getting ephemeral token:', error);
    res.status(500).json({ error: 'Failed to get ephemeral token' });
  }
});

router.post('/widget/session/:sessionId/book-appointment', async (req: Request, res: Response) => {
  try {
    const { sessionToken, customerName, customerPhone, customerEmail, appointmentDate, appointmentTime, notes } = req.body;
    const session = await widgetStorage.getSessionById(req.params.sessionId);
    
    if (!session || session.sessionToken !== sessionToken) {
      return res.status(404).json({ error: 'Session not found' });
    }
    
    const widget = await widgetStorage.getWidgetById(session.widgetId);
    if (!widget) {
      return res.status(404).json({ error: 'Widget not found' });
    }
    
    if (!customerName || !customerPhone || !appointmentDate || !appointmentTime) {
      return res.status(400).json({ 
        success: false, 
        message: 'Missing required fields: customerName, customerPhone, appointmentDate, appointmentTime' 
      });
    }
    
    // Normalize appointmentDate to YYYY-MM-DD format
    let normalizedDate: string | null = null;
    let parsedDate: Date | null = null;
    
    // Check if already in ISO format
    const isoDateMatch = appointmentDate.match(/^\d{4}-\d{2}-\d{2}$/);
    if (isoDateMatch) {
      normalizedDate = appointmentDate;
      parsedDate = new Date(appointmentDate + 'T12:00:00');
      logger.warn(`[Widget] Date already in ISO format: ${appointmentDate}`);
    } else {
      // Parse natural language date using chrono-node
      const chronoResult = chrono.parseDate(appointmentDate, new Date(), { forwardDate: true });
      if (chronoResult) {
        parsedDate = chronoResult;
        normalizedDate = formatDate(chronoResult, 'yyyy-MM-dd');
        logger.info(`[Widget] Parsed natural language date: "${appointmentDate}" -> ${normalizedDate}`);
      }
    }
    
    // If still couldn't parse, try common patterns
    if (!normalizedDate || !parsedDate) {
      const lowerDate = appointmentDate.toLowerCase().trim();
      const now = new Date();
      
      if (lowerDate === 'tomorrow') {
        parsedDate = new Date(now);
        parsedDate.setDate(parsedDate.getDate() + 1);
        normalizedDate = formatDate(parsedDate, 'yyyy-MM-dd');
      } else if (lowerDate === 'today') {
        parsedDate = now;
        normalizedDate = formatDate(parsedDate, 'yyyy-MM-dd');
      } else if (lowerDate === 'day after tomorrow') {
        parsedDate = new Date(now);
        parsedDate.setDate(parsedDate.getDate() + 2);
        normalizedDate = formatDate(parsedDate, 'yyyy-MM-dd');
      }
      
      if (normalizedDate) {
        logger.info(`[Widget] Parsed relative date: "${appointmentDate}" -> ${normalizedDate}`);
      }
    }
    
    if (!normalizedDate || !parsedDate) {
      return res.status(400).json({ 
        success: false, 
        message: `Invalid date format: "${appointmentDate}". Please provide a date like "tomorrow", "December 5th", or "2024-01-15".` 
      });
    }
    
    // Normalize appointmentTime to HH:MM format (24-hour)
    let normalizedTime = appointmentTime.trim();
    // Remove any seconds or AM/PM variations and ensure 24-hour format
    const timeMatch = normalizedTime.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
    if (timeMatch) {
      let hours = parseInt(timeMatch[1], 10);
      const minutes = timeMatch[2];
      const period = timeMatch[3];
      
      if (period) {
        // Convert 12-hour to 24-hour
        if (period.toUpperCase() === 'PM' && hours < 12) {
          hours += 12;
        } else if (period.toUpperCase() === 'AM' && hours === 12) {
          hours = 0;
        }
      }
      
      normalizedTime = `${hours.toString().padStart(2, '0')}:${minutes}`;
    }
    
    // Company comes from the owning widget row. Fail closed.
    const companyId: string | null = widget.companyId ?? null;
    if (!companyId) {
      logger.warn(`[Widget] Refusing appointment: owning widget ${widget.id} has no company_id`);
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    // Canonical booking authority (#196): the calendar, its rules and booking.created all come from the booking
    // service, so the appointment shows in the business's calendar. The legacy appointments table is not written.
    const result = await bookWidgetAppointment({ db }, {
      companyId,
      widgetId: widget.id,
      widgetName: widget.name ?? null,
      sessionId: session.id,
      customerName: String(customerName),
      customerPhone: String(customerPhone),
      customerEmail: customerEmail ? String(customerEmail) : null,
      date: normalizedDate,
      time: normalizedTime,
      notes: notes ? String(notes) : null,
    });
    if (result.ok === false) {
      return res.status(result.status).json({ success: false, message: result.message });
    }
    logger.info(`[Widget] Appointment booked on the canonical calendar: ${result.appointmentId}`);
    const when = new Intl.DateTimeFormat('en-AU', { timeZone: result.timezone, dateStyle: 'full', timeStyle: 'short' }).format(result.startsAt);
    res.json({
      success: true,
      message: `Appointment confirmed for ${customerName} on ${when}`,
      appointmentId: result.appointmentId,
      scheduledAt: result.startsAt.toISOString(),
    });
  } catch (error) {
    logger.error('Error booking appointment:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Failed to book appointment. Please try again.' 
    });
  }
});

// Knowledge Base lookup endpoint for widget sessions
router.post('/widget/session/:sessionId/knowledge-lookup', async (req: Request, res: Response) => {
  try {
    const { sessionToken, query } = req.body;
    const session = await widgetStorage.getSessionById(req.params.sessionId);
    
    if (!session || session.sessionToken !== sessionToken) {
      return res.status(404).json({ error: 'Session not found' });
    }
    
    const widget = await widgetStorage.getWidgetById(session.widgetId);
    if (!widget) {
      return res.status(404).json({ error: 'Widget not found' });
    }
    
    if (!query || typeof query !== 'string') {
      return res.status(400).json({ 
        found: false, 
        message: 'Query is required' 
      });
    }
    
    // Get the agent's knowledge base IDs
    let knowledgeBaseIds: string[] = [];
    if (widget.agentId) {
      const [agent] = await db
        .select({
          knowledgeBaseIds: agents.knowledgeBaseIds,
        })
        .from(agents)
        .where(eq(agents.id, widget.agentId))
        .limit(1);
      
      if (agent && agent.knowledgeBaseIds && agent.knowledgeBaseIds.length > 0) {
        knowledgeBaseIds = agent.knowledgeBaseIds;
      }
    }
    
    if (knowledgeBaseIds.length === 0) {
      return res.json({ 
        found: false, 
        message: 'No knowledge base configured for this agent.' 
      });
    }
    
    logger.info(`[Widget KB] Searching for: "${query.substring(0, 50)}..." in ${knowledgeBaseIds.length} knowledge bases`);
    
    // Scope comes from the widget row only. A widget with no company is refused before any search.
    if (!widget.companyId) {
      logger.warn(`[Widget KB] Refused: widget ${widget.id} has no company scope`);
      return res.json({
        found: false,
        message: 'Knowledge lookup is not available for this widget.'
      });
    }

    const results = await RAGKnowledgeService.searchKnowledge(
      { companyId: widget.companyId, userId: widget.userId },
      query,
      knowledgeBaseIds,
      5 // max results
    );
    
    if (results.length === 0) {
      return res.json({ 
        found: false, 
        message: 'No relevant information found in the knowledge base.' 
      });
    }
    
    // Format results for the agent
    const formattedResults = RAGKnowledgeService.formatResultsForAgent(results, 800);
    
    logger.info(`[Widget KB] Found ${results.length} results for session ${session.id}`);
    
    res.json({
      found: true,
      content: formattedResults,
      resultCount: results.length,
    });
  } catch (error) {
    logger.error('Error in knowledge lookup:', error);
    res.status(500).json({ 
      found: false, 
      message: 'Failed to search knowledge base. Please try again.' 
    });
  }
});
}
