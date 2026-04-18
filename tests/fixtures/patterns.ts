/**
 * Test fixtures for learned patterns
 */

import type { PatternData } from '../../src/memory/simple-storage.js';

export const mockBugFixPattern: PatternData = {
  taskType: 'action',
  contextProvided: [
    {
      question: "What's the timeline for this fix?",
      answer: 'This week',
      timestamp: '2026-01-13T10:00:00.000Z',
    },
    {
      question: 'Should we notify affected customers?',
      answer: 'Yes',
      timestamp: '2026-01-13T10:00:30.000Z',
    },
  ],
  enrichmentGaps: ['deadline_preferences', 'stakeholder_identification'],
  timestamp: '2026-01-13T10:01:00.000Z',
};

export const mockMeetingPattern: PatternData = {
  taskType: 'meeting',
  contextProvided: [
    {
      question: 'Who should attend this meeting?',
      answer: 'Design team leads',
      timestamp: '2026-01-13T11:00:00.000Z',
    },
    {
      question: 'How long should the meeting be?',
      answer: '1 hour',
      timestamp: '2026-01-13T11:00:30.000Z',
    },
  ],
  enrichmentGaps: ['attendee_preferences', 'duration_standards'],
  timestamp: '2026-01-13T11:01:00.000Z',
};

export const mockDecisionPattern: PatternData = {
  taskType: 'decision',
  contextProvided: [
    {
      question: 'What are the key decision criteria?',
      answer: 'ROI and time to market',
      timestamp: '2026-01-13T12:00:00.000Z',
    },
    {
      question: 'Who needs to approve this?',
      answer: 'Executive team',
      timestamp: '2026-01-13T12:00:30.000Z',
    },
  ],
  enrichmentGaps: ['decision_criteria', 'approval_chain'],
  timestamp: '2026-01-13T12:01:00.000Z',
};
