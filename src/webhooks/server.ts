/**
 * Fastify webhook server
 * POST /enrich — process a raw thought from Apple Shortcuts
 * GET  /health  — liveness check
 */

import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import { createHmac, timingSafeEqual } from 'crypto';
import { loadConfig, isConfigured } from '../shared/config.js';
import { createLogger } from '../shared/logger.js';
import { EnrichmentPipeline } from '../agents/enrichment-pipeline.js';
import { getStorage } from '../memory/simple-storage.js';
import { getQAProcessor } from '../agents/slack/qa-processor.js';
import { getAuthUrl, handleAuthCallback } from '../agents/google-auth.js';
import type { ShortcutTaskInput } from '../shared/types.js';

const logger = createLogger({ module: 'webhook-server' });

function verifySlackSignature(signingSecret: string, rawBody: string, request: FastifyRequest): boolean {
  const timestamp = request.headers['x-slack-request-timestamp'] as string | undefined;
  const signature = request.headers['x-slack-signature'] as string | undefined;

  if (!timestamp || !signature) return false;

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > 300) return false;

  const baseString = `v0:${timestamp}:${rawBody}`;
  const computed = 'v0=' + createHmac('sha256', signingSecret).update(baseString).digest('hex');

  try {
    return timingSafeEqual(Buffer.from(computed), Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Validate the incoming body loosely — Fastify gives us unknown.
 */
function parseBody(body: unknown): ShortcutTaskInput {
  if (typeof body !== 'object' || body === null) {
    throw new Error('Request body must be a JSON object');
  }

  const obj = body as Record<string, unknown>;

  if (typeof obj['Gedanke'] !== 'string' || obj['Gedanke'].trim() === '') {
    throw new Error('"Gedanke" field is required and must be a non-empty string');
  }

  const validTags = ['Todo', 'Idea', 'Problem', 'Note', 'Decision'];
  const validUrgencies = ['Today', 'This week', 'This month', 'Anytime'];

  const tag = typeof obj['Tag'] === 'string' && validTags.includes(obj['Tag']) ? obj['Tag'] as ShortcutTaskInput['Tag'] : undefined;
  const urgency = typeof obj['Urgency'] === 'string' && validUrgencies.includes(obj['Urgency']) ? obj['Urgency'] as ShortcutTaskInput['Urgency'] : undefined;

  return {
    Gedanke: obj['Gedanke'] as string,
    Tag: tag,
    Urgency: urgency,
  };
}

export async function buildServer(): Promise<FastifyInstance> {
  const config = loadConfig();
  const secret = config.WEBHOOK_SECRET;

  const server = Fastify({ logger: false });
  const pipeline = new EnrichmentPipeline();

  const slackSigningSecret = config.SLACK_SIGNING_SECRET;

  const rawBodies = new WeakMap<FastifyRequest, string>();
  server.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString();
    rawBodies.set(request, raw);
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  server.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.url === '/' || request.url === '/health') return;
    if (request.url.startsWith('/slack/')) return;
    if (request.url.startsWith('/oauth/')) return;

    if (secret !== '') {
      const auth = request.headers['authorization'];
      if (auth !== `Bearer ${secret}`) {
        await reply.code(401).send({ error: 'Unauthorized' });
      }
    }
  });

  server.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.url.startsWith('/slack/')) return;

    if (slackSigningSecret !== '') {
      const raw = rawBodies.get(request) ?? '';
      if (!verifySlackSignature(slackSigningSecret, raw, request)) {
        logger.warn({ url: request.url }, 'Invalid Slack signature');
        await reply.code(401).send({ error: 'Invalid Slack signature' });
      }
    }
  });

  // Health check (both / and /health for deployment compatibility)
  server.get('/', async () => {
    return { status: 'ok' };
  });

  server.get('/health', async () => {
    return { status: 'ok' };
  });

  const storage = getStorage();

  // List all enriched tasks
  server.get('/tasks', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      const tasks = await storage.getAllTasks();
      return reply.code(200).send({ tasks, count: tasks.length });
    } catch (err) {
      logger.error({ err }, 'Failed to fetch tasks');
      return reply.code(500).send({ error: 'Failed to fetch tasks' });
    }
  });

  // Get a single task by ID
  server.get('/tasks/:id', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    try {
      const task = await storage.getTaskById(request.params.id);
      if (!task) {
        return reply.code(404).send({ error: 'Task not found' });
      }
      return reply.code(200).send(task);
    } catch (err) {
      logger.error({ err }, 'Failed to fetch task');
      return reply.code(500).send({ error: 'Failed to fetch task' });
    }
  });

  // Enrich endpoint
  server.post('/enrich', async (request: FastifyRequest, reply: FastifyReply) => {
    logger.info({ body: request.body }, 'POST /enrich received');

    if (!isConfigured('claude')) {
      logger.warn('Claude not configured — returning 503');
      return reply.code(503).send({ error: 'ANTHROPIC_API_KEY is not configured' });
    }

    let input: ShortcutTaskInput;
    try {
      input = parseBody(request.body);
      logger.info({ gedanke: input.Gedanke.slice(0, 80) }, 'Parsed input');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid request body';
      logger.warn({ err: message }, 'Bad request body');
      return reply.code(400).send({ error: message });
    }

    try {
      const result = await pipeline.process(input);
      logger.info({ taskId: result.task.id, slackConfigured: isConfigured('slack') }, 'Enrichment complete');
      return reply.code(200).send(result);
    } catch (err) {
      logger.error({ err }, 'Enrichment failed');
      return reply.code(500).send({ error: 'Internal enrichment error' });
    }
  });

  server.post('/slack/events', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as Record<string, unknown>;
    logger.info({ type: body['type'] }, 'POST /slack/events received');

    if (body['type'] === 'url_verification') {
      logger.info('Slack URL verification challenge received');
      return reply.code(200).send({ challenge: body['challenge'] });
    }

    if (body['type'] === 'event_callback') {
      const event = body['event'] as Record<string, unknown> | undefined;
      logger.info({ eventType: event?.['type'], threadTs: event?.['thread_ts'], botId: event?.['bot_id'], text: event?.['text'] }, 'Slack event received');

      if (event && event['type'] === 'message' && event['thread_ts'] && !event['bot_id']) {
        const threadTs = event['thread_ts'] as string;
        logger.info({ threadTs }, 'Thread reply detected, looking for matching task');

        const threads = await storage.getAllSlackThreads();
        const matchingThread = threads.find(t => t.threadTs === threadTs);

        if (matchingThread && isConfigured('claude')) {
          logger.info({ taskId: matchingThread.taskId }, 'Found matching task, processing reply');
          const qa = getQAProcessor();
          qa.processThreadReplies(matchingThread.taskId).catch(async (err) => {
            logger.error({ err, taskId: matchingThread.taskId }, 'Auto Q&A processing failed');
            // Surface the error to the user in Slack instead of silent failure
            if (isConfigured('slack')) {
              try {
                const { getSlackAgent } = await import('../agents/slack/slack-agent.js');
                const slackAgent = getSlackAgent();
                await slackAgent.postFollowUp(threadTs, `:warning: Something went wrong processing your reply. Please try again.`, matchingThread.channel);
              } catch { /* best effort */ }
            }
          });
        } else {
          logger.warn({ threadTs, matchFound: !!matchingThread, claudeConfigured: isConfigured('claude') }, 'No matching thread or Claude not configured');
        }
      }
    }

    return reply.code(200).send({ ok: true });
  });

  server.post('/slack/process-replies/:taskId', async (request: FastifyRequest<{ Params: { taskId: string } }>, reply: FastifyReply) => {
    if (!isConfigured('slack') || !isConfigured('claude')) {
      return reply.code(503).send({ error: 'Slack or Claude not configured' });
    }

    try {
      const qa = getQAProcessor();
      const result = await qa.processThreadReplies(request.params.taskId);
      return reply.code(200).send(result);
    } catch (err) {
      logger.error({ err }, 'Failed to process Slack thread replies');
      return reply.code(500).send({ error: 'Failed to process thread replies' });
    }
  });

  server.post('/slack/process-all-replies', async (_request: FastifyRequest, reply: FastifyReply) => {
    if (!isConfigured('slack') || !isConfigured('claude')) {
      return reply.code(503).send({ error: 'Slack or Claude not configured' });
    }

    try {
      const threads = await storage.getAllSlackThreads();
      const qa = getQAProcessor();
      const results = [];

      for (const thread of threads) {
        const task = await storage.getTaskById(thread.taskId);
        if (task && task.status !== 'completed') {
          const result = await qa.processThreadReplies(thread.taskId);
          if (result.updated) {
            results.push({ taskId: thread.taskId, updated: true });
          }
        }
      }

      return reply.code(200).send({ processed: results.length, results });
    } catch (err) {
      logger.error({ err }, 'Failed to process all Slack replies');
      return reply.code(500).send({ error: 'Failed to process replies' });
    }
  });

  // OAuth endpoints
  server.get('/oauth/authorize', async (_request: FastifyRequest, reply: FastifyReply) => {
    if (!isConfigured('calendar')) {
      return reply.code(503).send({ error: 'Google OAuth not configured (missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)' });
    }
    const url = getAuthUrl();
    return reply.redirect(url);
  });

  server.get('/oauth/callback', async (request: FastifyRequest<{ Querystring: { code?: string; error?: string } }>, reply: FastifyReply) => {
    const query = request.query;
    if (query.error) {
      return reply.code(400).send({ error: `OAuth denied: ${query.error}` });
    }
    if (!query.code) {
      return reply.code(400).send({ error: 'Missing authorization code' });
    }
    try {
      await handleAuthCallback(query.code);
      return reply.code(200).send({ status: 'ok', message: 'Google OAuth tokens stored successfully' });
    } catch (err) {
      logger.error({ err }, 'OAuth callback failed');
      return reply.code(500).send({ error: 'Failed to exchange authorization code' });
    }
  });

  return server;
}

export async function startServer(): Promise<FastifyInstance> {
  const config = loadConfig();
  const server = await buildServer();

  await server.listen({ port: config.WEBHOOK_PORT, host: '0.0.0.0' });
  logger.info({ port: config.WEBHOOK_PORT }, 'Webhook server started');

  return server;
}
