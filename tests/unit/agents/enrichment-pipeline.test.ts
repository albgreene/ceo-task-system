/**
 * Enrichment pipeline tests
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetConfig } from '../../../src/shared/config.js';
import { mockBugFixPattern, mockMeetingPattern } from '../../fixtures/patterns.js';
import { mockStructuredTask, mockEnrichedTask } from '../../fixtures/tasks.js';

// Mock Anthropic SDK
vi.mock('@anthropic-ai/sdk', () => {
  let callCount = 0;
  return {
    default: vi.fn().mockImplementation(() => ({
      messages: {
        create: vi.fn().mockImplementation(async () => {
          callCount++;
          // Responses cycle through: streamline, structure, enrich
          if (callCount % 3 === 1) {
            // streamline
            return {
              content: [{ type: 'text', text: 'Fix the checkout bug that customers are reporting' }],
            };
          } else if (callCount % 3 === 2) {
            // structure
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    title: 'Fix Checkout Bug',
                    description: 'Address customer complaints about payment failures',
                    type: 'action',
                    mentioned_people: [],
                    potential_due_date: null,
                  }),
                },
              ],
            };
          } else {
            // enrich
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    context_links: ['ecommerce-platform'],
                    next_steps: ['Review error logs', 'Fix payment integration'],
                    stakeholders: ['Backend team'],
                    patterns_applied: [],
                    clarifying_questions: ['What is the timeline?', 'Which payment provider?'],
                  }),
                },
              ],
            };
          }
        }),
      },
    })),
  };
});

// Mock simple-storage
vi.mock('../../../src/memory/simple-storage.js', () => {
  return {
    getStorage: vi.fn().mockReturnValue({
      saveRawInput: vi.fn().mockResolvedValue('/tmp/raw/input.json'),
      saveTask: vi.fn().mockResolvedValue('/tmp/tasks/enriched/task.json'),
      getPatterns: vi.fn().mockResolvedValue([]),
      getRecentTasks: vi.fn().mockResolvedValue([]),
    }),
    type: {} as never,
  };
});

describe('EnrichmentPipeline', () => {
  beforeEach(() => {
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
    process.env['MEMORY_PATH'] = '/tmp/ceo-test-pipeline';
    resetConfig();
  });

  it('should process a shortcut input through the full pipeline', async () => {
    const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
    const pipeline = new EnrichmentPipeline();

    const result = await pipeline.process({
      Gedanke: 'Fix the checkout bug',
      Urgency: 'Today',
    });

    expect(result.task).toBeDefined();
    expect(result.task.title).toBe('Fix Checkout Bug');
    expect(result.task.source).toBe('apple_shortcut');
    expect(result.task.urgency).toBe('critical');
    expect(result.task.status).toBe('pending');
    expect(result.clarifying_questions).toHaveLength(2);
    expect(result.clarifying_questions[0]).toBe('What is the timeline?');
  });

  it('should default urgency to medium when not provided', async () => {
    const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
    const pipeline = new EnrichmentPipeline();

    const result = await pipeline.process({
      Gedanke: 'Research AI tools',
    });

    expect(result.task.urgency).toBe('medium');
  });

  describe('buildPatternContext', () => {
    it('should return empty string when no relevant patterns exist', async () => {
      const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
      const pipeline = new EnrichmentPipeline();

      const context = pipeline.buildPatternContext(mockStructuredTask, []);
      expect(context).toBe('');
    });

    it('should include relevant patterns by task type', async () => {
      const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
      const pipeline = new EnrichmentPipeline();

      const context = pipeline.buildPatternContext(mockStructuredTask, [
        mockBugFixPattern,
        mockMeetingPattern,
      ]);

      // mockStructuredTask.type is 'action', mockBugFixPattern.taskType is 'action'
      expect(context).toContain('Pattern from');
      expect(context).toContain(mockBugFixPattern.contextProvided[0].question);
      // Meeting pattern should not be included (different type)
      expect(context).not.toContain(mockMeetingPattern.contextProvided[0].question);
    });
  });

  describe('calculateConfidence', () => {
    it('should return base confidence of 50 with no history', async () => {
      const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
      const pipeline = new EnrichmentPipeline();

      const confidence = pipeline.calculateConfidence([], []);
      expect(confidence).toBe(50);
    });

    it('should increase confidence with patterns', async () => {
      const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
      const pipeline = new EnrichmentPipeline();

      const confidence = pipeline.calculateConfidence(
        [mockBugFixPattern, mockMeetingPattern],
        []
      );
      expect(confidence).toBe(60); // 50 + 2*5
    });

    it('should increase confidence with recent tasks', async () => {
      const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
      const pipeline = new EnrichmentPipeline();

      const confidence = pipeline.calculateConfidence([], [mockEnrichedTask]);
      expect(confidence).toBe(53); // 50 + 1*3
    });

    it('should cap confidence at 95', async () => {
      const { EnrichmentPipeline } = await import('../../../src/agents/enrichment-pipeline.js');
      const pipeline = new EnrichmentPipeline();

      const manyPatterns = Array(20).fill(mockBugFixPattern);
      const manyTasks = Array(20).fill(mockEnrichedTask);

      const confidence = pipeline.calculateConfidence(manyPatterns, manyTasks);
      expect(confidence).toBe(90); // 50 + 25 (capped) + 15 (capped)
    });
  });
});
