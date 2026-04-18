/**
 * Webhook server tests
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { type FastifyInstance } from 'fastify';
import { resetConfig } from '../../../src/shared/config.js';

// Mock the enrichment pipeline before importing the server
vi.mock('../../../src/agents/enrichment-pipeline.js', () => {
  return {
    EnrichmentPipeline: vi.fn().mockImplementation(() => ({
      process: vi.fn().mockResolvedValue({
        task: {
          id: 'mock-id',
          title: 'Mock Task',
          description: 'Mocked enriched task',
          type: 'action',
          urgency: 'medium',
          mentioned_people: [],
          potential_due_date: null,
          original_input: 'test thought',
          source: 'apple_shortcut',
          created_at: '2026-01-13T10:00:00.000Z',
          status: 'pending',
          context_links: [],
          next_steps: ['Step 1'],
          stakeholders: [],
          enrichment_confidence: 50,
          patterns_applied: [],
          enriched_at: '2026-01-13T10:00:15.000Z',
        },
        clarifying_questions: ['What is the deadline?'],
      }),
    })),
  };
});

describe('Webhook Server', () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
    process.env['WEBHOOK_PORT'] = '0';
    process.env['MEMORY_PATH'] = '/tmp/ceo-test-webhook';
    resetConfig();

    const { buildServer } = await import('../../../src/webhooks/server.js');
    server = await buildServer();
  });

  afterAll(async () => {
    await server.close();
  });

  describe('GET /health', () => {
    it('should return ok status', async () => {
      const response = await server.inject({
        method: 'GET',
        url: '/health',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ok' });
    });
  });

  describe('POST /enrich', () => {
    it('should enrich a valid thought', async () => {
      const response = await server.inject({
        method: 'POST',
        url: '/enrich',
        payload: { Gedanke: 'Fix the checkout bug' },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.task).toBeDefined();
      expect(body.task.id).toBe('mock-id');
      expect(body.clarifying_questions).toBeDefined();
    });

    it('should reject request with missing thought', async () => {
      const response = await server.inject({
        method: 'POST',
        url: '/enrich',
        payload: { Urgency: 'high' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().error).toContain('Gedanke');
    });

    it('should reject request with empty Gedanke', async () => {
      const response = await server.inject({
        method: 'POST',
        url: '/enrich',
        payload: { Gedanke: '   ' },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should reject non-object body', async () => {
      const response = await server.inject({
        method: 'POST',
        url: '/enrich',
        payload: 'just a string',
        headers: { 'content-type': 'application/json' },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should accept optional urgency field', async () => {
      const response = await server.inject({
        method: 'POST',
        url: '/enrich',
        payload: { Gedanke: 'Important task', Urgency: 'Today' },
      });

      expect(response.statusCode).toBe(200);
    });
  });

  describe('Bearer auth', () => {
    let authedServer: FastifyInstance;

    beforeAll(async () => {
      process.env['WEBHOOK_SECRET'] = 'test-secret-token';
      resetConfig();

      const { buildServer } = await import('../../../src/webhooks/server.js');
      authedServer = await buildServer();
    });

    afterAll(async () => {
      await authedServer.close();
      delete process.env['WEBHOOK_SECRET'];
      resetConfig();
    });

    it('should reject unauthenticated requests to /enrich', async () => {
      const response = await authedServer.inject({
        method: 'POST',
        url: '/enrich',
        payload: { Gedanke: 'test' },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should accept authenticated requests', async () => {
      const response = await authedServer.inject({
        method: 'POST',
        url: '/enrich',
        payload: { Gedanke: 'test thought' },
        headers: { authorization: 'Bearer test-secret-token' },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should allow health check without auth', async () => {
      const response = await authedServer.inject({
        method: 'GET',
        url: '/health',
      });

      expect(response.statusCode).toBe(200);
    });
  });
});
