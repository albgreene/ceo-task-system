/**
 * Test fixtures for tasks
 */

import type { StructuredTask, EnrichedTask, ShortcutTaskInput } from '../../src/shared/types.js';

export const mockStructuredTask: StructuredTask = {
  id: 'test-task-123',
  title: 'Fix Checkout Bug',
  description: 'Address customer complaints about payment failures in checkout system',
  type: 'action',
  urgency: 'high',
  mentioned_people: [],
  potential_due_date: null,
  original_input: 'We need to fix the checkout bug people are complaining about',
  source: 'quick_task',
  created_at: '2026-01-13T10:00:00.000Z',
};

export const mockEnrichedTask: EnrichedTask = {
  ...mockStructuredTask,
  status: 'enriching',
  context_links: ['ecommerce-platform', 'payment-gateway'],
  next_steps: [
    'Review error logs for checkout failures',
    'Identify root cause in payment integration',
    'Deploy fix to staging environment',
    'Test with sample transactions',
    'Deploy to production',
  ],
  stakeholders: ['Backend team', 'Payment provider'],
  enrichment_confidence: 75,
  patterns_applied: ['urgent-bug-fix'],
  enriched_at: '2026-01-13T10:00:15.000Z',
};

export const mockHighConfidenceTask: EnrichedTask = {
  ...mockStructuredTask,
  id: 'test-task-456',
  status: 'enriching',
  context_links: ['ecommerce-platform', 'payment-gateway', 'backend-team'],
  next_steps: [
    'Assign to Alex (Backend Lead)',
    'Review checkout error logs',
    'Fix payment integration bug',
    'Test in staging',
    'Deploy to production',
    'Notify affected customers',
  ],
  stakeholders: ['Alex (Backend Lead)', 'Customer Support'],
  enrichment_confidence: 92,
  patterns_applied: ['urgent-bug-fix', 'payment-issue', 'this-week-timeline'],
  enriched_at: '2026-01-13T10:05:00.000Z',
};

export const mockShortcutInput: ShortcutTaskInput = {
  Gedanke: 'We need to fix the checkout bug people are complaining about',
  Tag: 'Problem',
  Urgency: 'Today',
};

export const mockMinimalShortcutInput: ShortcutTaskInput = {
  Gedanke: 'Research AI tools for content creation',
};

export const mockBugFixInput = 'We need to fix the checkout bug people are complaining about';
export const mockMeetingInput = 'Schedule a meeting with the design team next week';
export const mockResearchInput = 'Research AI tools for content creation';
export const mockVagueInput = 'I want to improve our website';
