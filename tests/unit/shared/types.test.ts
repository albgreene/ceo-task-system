/**
 * Type validation tests
 * Ensures type definitions are correct
 */

import { describe, it, expect } from 'vitest';
import type {
  StructuredTask,
  EnrichedTask,
  TaskType,
  TaskUrgency,
  TaskSource,
  ShortcutTaskInput,
  EnrichmentResponse,
  BatchEnrichmentResponse,
} from '../../../src/shared/types.js';

describe('Type Definitions', () => {
  describe('StructuredTask', () => {
    it('should accept valid structured task', () => {
      const task: StructuredTask = {
        id: 'task-123',
        title: 'Test Task',
        description: 'A test task description',
        type: 'action',
        urgency: 'medium',
        mentioned_people: ['John', 'Jane'],
        potential_due_date: '2025-01-15',
        original_input: 'Original voice memo text',
        source: 'voice_memo',
        created_at: new Date().toISOString(),
      };

      expect(task.id).toBe('task-123');
      expect(task.type).toBe('action');
    });

    it('should allow null due date', () => {
      const task: StructuredTask = {
        id: 'task-456',
        title: 'Task without due date',
        description: 'No deadline',
        type: 'information',
        urgency: 'low',
        mentioned_people: [],
        potential_due_date: null,
        original_input: 'Quick note',
        source: 'quick_task',
        created_at: new Date().toISOString(),
      };

      expect(task.potential_due_date).toBeNull();
    });
  });

  describe('TaskType', () => {
    it('should only allow valid task types', () => {
      const validTypes: TaskType[] = ['action', 'decision', 'information', 'meeting'];
      expect(validTypes).toHaveLength(4);
    });
  });

  describe('TaskUrgency', () => {
    it('should only allow valid urgency levels', () => {
      const validUrgencies: TaskUrgency[] = ['low', 'medium', 'high', 'critical'];
      expect(validUrgencies).toHaveLength(4);
    });
  });

  describe('TaskSource', () => {
    it('should include apple_shortcut', () => {
      const sources: TaskSource[] = ['voice_memo', 'email', 'quick_task', 'apple_shortcut'];
      expect(sources).toHaveLength(4);
      expect(sources).toContain('apple_shortcut');
    });
  });

  describe('EnrichedTask', () => {
    it('should extend StructuredTask with enrichment fields', () => {
      const enrichedTask: EnrichedTask = {
        id: 'task-789',
        title: 'Enriched Task',
        description: 'A task with full enrichment',
        type: 'meeting',
        urgency: 'high',
        mentioned_people: ['CEO', 'CTO'],
        potential_due_date: '2025-01-20',
        original_input: 'Schedule meeting with tech team',
        source: 'email',
        created_at: new Date().toISOString(),
        status: 'completed',
        context_links: ['@link[context/projects/tech-review.md]'],
        next_steps: ['Send calendar invite', 'Prepare agenda'],
        stakeholders: ['Engineering Team'],
        enrichment_confidence: 95,
        patterns_applied: ['meeting-preference-morning'],
        enriched_at: new Date().toISOString(),
      };

      expect(enrichedTask.enrichment_confidence).toBe(95);
      expect(enrichedTask.context_links).toHaveLength(1);
    });
  });

  describe('ShortcutTaskInput', () => {
    it('should accept minimal input with only Gedanke', () => {
      const input: ShortcutTaskInput = {
        Gedanke: 'We need to fix the checkout bug',
      };

      expect(input.Gedanke).toBe('We need to fix the checkout bug');
      expect(input.Urgency).toBeUndefined();
    });

    it('should accept full input with all fields', () => {
      const input: ShortcutTaskInput = {
        Gedanke: 'Schedule board meeting',
        Tag: 'Todo',
        Urgency: 'This week',
      };

      expect(input.Urgency).toBe('This week');
      expect(input.Tag).toBe('Todo');
    });
  });

  describe('EnrichmentResponse', () => {
    it('should contain task and clarifying questions', () => {
      const response: EnrichmentResponse = {
        task: {
          id: 'task-abc',
          title: 'Test',
          description: 'Test task',
          type: 'action',
          urgency: 'medium',
          mentioned_people: [],
          potential_due_date: null,
          original_input: 'test',
          source: 'apple_shortcut',
          created_at: new Date().toISOString(),
          status: 'pending',
          context_links: [],
          next_steps: ['Do the thing'],
          stakeholders: [],
          enrichment_confidence: 50,
          patterns_applied: [],
          enriched_at: new Date().toISOString(),
        },
        clarifying_questions: ['What is the deadline?'],
      };

      expect(response.clarifying_questions).toHaveLength(1);
      expect(response.task.source).toBe('apple_shortcut');
    });
  });

  describe('BatchEnrichmentResponse', () => {
    it('should contain array of results', () => {
      const batch: BatchEnrichmentResponse = {
        results: [],
        processed_at: new Date().toISOString(),
      };

      expect(batch.results).toEqual([]);
      expect(batch.processed_at).toBeDefined();
    });
  });
});
