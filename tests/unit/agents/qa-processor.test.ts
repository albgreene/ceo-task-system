/**
 * QA Processor tests
 * Covers the reply processing paths that were silently failing
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetConfig } from '../../../src/shared/config.js';
import { mockEnrichedTask } from '../../fixtures/tasks.js';
import type { EnrichedTask } from '../../../src/shared/types.js';

// Track what the mock Slack agent posts
const slackPostFollowUp = vi.fn().mockResolvedValue(undefined);
const slackGetThreadReplies = vi.fn();

// Track what storage does
const storageSaveTask = vi.fn().mockResolvedValue(undefined);
const storageSavePattern = vi.fn().mockResolvedValue(undefined);

// Control Claude responses per test
let claudeResponse: string;

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: {
      create: vi.fn().mockImplementation(async () => ({
        content: [{ type: 'text', text: claudeResponse }],
      })),
    },
  })),
}));

vi.mock('../../../src/agents/slack/slack-agent.js', () => ({
  getSlackAgent: vi.fn().mockReturnValue({
    postFollowUp: slackPostFollowUp,
    getThreadReplies: slackGetThreadReplies,
  }),
}));

const pendingTask: EnrichedTask = {
  ...mockEnrichedTask,
  id: 'qa-test-task',
  status: 'awaiting_response',
};
const completedTask: EnrichedTask = {
  ...mockEnrichedTask,
  id: 'qa-test-task',
  status: 'completed',
};

vi.mock('../../../src/memory/simple-storage.js', () => ({
  getStorage: vi.fn().mockReturnValue({
    getSlackThread: vi.fn().mockResolvedValue({
      taskId: 'qa-test-task',
      threadTs: '1234567890.123456',
      channel: 'C123',
    }),
    getTaskById: vi.fn().mockImplementation(async (id: string) => {
      if (id === 'qa-test-task') return pendingTask;
      if (id === 'completed-task') return completedTask;
      return null;
    }),
    saveTask: storageSaveTask,
    savePattern: storageSavePattern,
    getPatterns: vi.fn().mockResolvedValue([]),
  }),
}));

describe('QAProcessor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
    process.env['CLAUDE_MODEL'] = 'claude-sonnet-4-20250514';
    resetConfig();

    // Default: user replied with letter "B", 1 reply in thread
    slackGetThreadReplies.mockResolvedValue([
      { text: 'B', user: 'U123', ts: '1234567891.000000', isBot: false },
    ]);
  });

  it('should post a follow-up MCQ when Claude returns a valid next question', async () => {
    claudeResponse = JSON.stringify({
      conversation_ended: false,
      follow_up_message: 'Got it, option B.',
      updated_description: 'Updated description',
      updated_next_steps: [],
      updated_stakeholders: [],
      new_confidence: 35,
      ready_for_plan: false,
      next_question: {
        question: 'What is the deadline?',
        options: { A: 'This week', B: 'Next week', C: 'This month', D: 'No deadline' },
      },
      learned_patterns: [],
    });

    const { QAProcessor } = await import('../../../src/agents/slack/qa-processor.js');
    const qa = new QAProcessor();
    const result = await qa.processThreadReplies('qa-test-task');

    expect(result.updated).toBe(true);
    expect(slackPostFollowUp).toHaveBeenCalledOnce();
    const posted = slackPostFollowUp.mock.calls[0][1] as string;
    expect(posted).toContain('What is the deadline?');
    expect(posted).toContain('*A.*');
    expect(posted).toContain('*D.*');
  });

  it('should post a plan when Claude says ready_for_plan', async () => {
    claudeResponse = JSON.stringify({
      conversation_ended: false,
      follow_up_message: 'Here is the plan.',
      updated_description: 'Full description',
      updated_next_steps: ['Step 1', 'Step 2'],
      updated_stakeholders: ['Alice'],
      new_confidence: 80,
      ready_for_plan: true,
      next_question: null,
      learned_patterns: [],
    });

    const { QAProcessor } = await import('../../../src/agents/slack/qa-processor.js');
    const qa = new QAProcessor();
    const result = await qa.processThreadReplies('qa-test-task');

    expect(result.updated).toBe(true);
    expect(slackPostFollowUp).toHaveBeenCalledOnce();
    const posted = slackPostFollowUp.mock.calls[0][1] as string;
    expect(posted).toContain('Here is the plan.');
    expect(posted).toContain('Step 1');
    expect(posted).toContain('Alice');
  });

  it('should post fallback when Claude returns no plan AND no question', async () => {
    claudeResponse = JSON.stringify({
      conversation_ended: false,
      follow_up_message: 'Interesting, tell me more.',
      updated_description: 'Updated',
      updated_next_steps: [],
      updated_stakeholders: [],
      new_confidence: 30,
      ready_for_plan: false,
      next_question: null,
      learned_patterns: [],
    });

    const { QAProcessor } = await import('../../../src/agents/slack/qa-processor.js');
    const qa = new QAProcessor();
    const result = await qa.processThreadReplies('qa-test-task');

    expect(result.updated).toBe(true);
    expect(slackPostFollowUp).toHaveBeenCalledOnce();
    const posted = slackPostFollowUp.mock.calls[0][1] as string;
    // Should post the follow_up_message as fallback instead of silence
    expect(posted).toContain('Interesting, tell me more.');
  });

  it('should post fallback when next_question has invalid shape', async () => {
    claudeResponse = JSON.stringify({
      conversation_ended: false,
      follow_up_message: '',
      updated_description: 'Updated',
      updated_next_steps: [],
      updated_stakeholders: [],
      new_confidence: 30,
      ready_for_plan: false,
      next_question: 'What should we do?', // string instead of object
      learned_patterns: [],
    });

    const { QAProcessor } = await import('../../../src/agents/slack/qa-processor.js');
    const qa = new QAProcessor();
    const result = await qa.processThreadReplies('qa-test-task');

    expect(result.updated).toBe(true);
    expect(slackPostFollowUp).toHaveBeenCalledOnce();
    // Should NOT crash — should post a fallback
    const posted = slackPostFollowUp.mock.calls[0][1] as string;
    expect(posted).toBeTruthy();
  });

  it('should post fallback when next_question.options is missing', async () => {
    claudeResponse = JSON.stringify({
      conversation_ended: false,
      follow_up_message: 'Hmm.',
      updated_description: 'Updated',
      updated_next_steps: [],
      updated_stakeholders: [],
      new_confidence: 30,
      ready_for_plan: false,
      next_question: { question: 'What deadline?' }, // missing options
      learned_patterns: [],
    });

    const { QAProcessor } = await import('../../../src/agents/slack/qa-processor.js');
    const qa = new QAProcessor();
    const result = await qa.processThreadReplies('qa-test-task');

    expect(result.updated).toBe(true);
    expect(slackPostFollowUp).toHaveBeenCalledOnce();
    // Should NOT crash — should post a fallback
    const posted = slackPostFollowUp.mock.calls[0][1] as string;
    expect(posted).toBeTruthy();
  });

  it('should mark task completed when Claude says conversation_ended', async () => {
    claudeResponse = JSON.stringify({ conversation_ended: true });

    const { QAProcessor } = await import('../../../src/agents/slack/qa-processor.js');
    const qa = new QAProcessor();
    const result = await qa.processThreadReplies('qa-test-task');

    expect(result.updated).toBe(true);
    expect(result.task?.status).toBe('completed');
    expect(storageSaveTask).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'completed' })
    );
  });

  it('should save learned patterns from Claude response', async () => {
    claudeResponse = JSON.stringify({
      conversation_ended: false,
      follow_up_message: 'Got it.',
      updated_description: 'Updated',
      updated_next_steps: [],
      updated_stakeholders: [],
      new_confidence: 40,
      ready_for_plan: false,
      next_question: {
        question: 'Next Q?',
        options: { A: 'a', B: 'b', C: 'c', D: 'd' },
      },
      learned_patterns: [
        { question: 'What scope?', answer: 'B - limited', insight: 'Prefers limited scope' },
      ],
    });

    const { QAProcessor } = await import('../../../src/agents/slack/qa-processor.js');
    const qa = new QAProcessor();
    await qa.processThreadReplies('qa-test-task');

    expect(storageSavePattern).toHaveBeenCalledOnce();
    expect(storageSavePattern).toHaveBeenCalledWith(
      expect.objectContaining({
        taskType: 'action',
        contextProvided: expect.arrayContaining([
          expect.objectContaining({ question: 'What scope?', answer: 'B - limited' }),
        ]),
      })
    );
  });
});
