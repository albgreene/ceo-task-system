/**
 * Core type definitions for the CEO Task Processing System
 */

// Task Types
export type TaskType = 'action' | 'decision' | 'information' | 'meeting';
export type TaskUrgency = 'low' | 'medium' | 'high' | 'critical';
export type TaskStatus = 'pending' | 'enriching' | 'awaiting_response' | 'completed';
export type TaskSource = 'voice_memo' | 'email' | 'quick_task' | 'apple_shortcut';

// Structured Task (output of structuring module)
export interface StructuredTask {
  id: string;
  title: string;
  description: string;
  type: TaskType;
  urgency: TaskUrgency;
  mentioned_people: string[];
  potential_due_date: string | null;
  original_input: string;
  source: TaskSource;
  created_at: string;
}

// Enriched Task (output of enrichment module)
export interface EnrichedTask extends StructuredTask {
  status: TaskStatus;
  assumptions: string;
  context_links: string[];
  next_steps: string[];
  stakeholders: string[];
  enrichment_confidence: number;
  patterns_applied: string[];
  last_mcq?: MCQuestion;
  enriched_at: string;
}

// Agent Message Types
export type AgentMessageType =
  | 'NEW_TASK'
  | 'TASK_ENRICHED'
  | 'SCHEDULE_MEETING'
  | 'MEETING_SCHEDULED'
  | 'DRAFT_RESPONSE'
  | 'CEO_RESPONSE';

export interface AgentMessage<T = unknown> {
  id: string;
  type: AgentMessageType;
  payload: T;
  timestamp: string;
  source_agent: string;
  target_agent?: string;
}

// Meeting Types
export interface MeetingRequest {
  task_id: string;
  title: string;
  description: string;
  attendees: string[];
  duration_minutes: number;
  preferred_times?: string[];
  deadline?: string;
}

export interface MeetingDetails {
  task_id: string;
  event_id: string;
  title: string;
  start_time: string;
  end_time: string;
  attendees: string[];
  meeting_link?: string;
  calendar_link: string;
}

// Email Types
export interface EmailDraft {
  task_id: string;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  in_reply_to?: string;
  thread_id?: string;
}

// Q&A Types
export interface QAQuestion {
  id: string;
  task_id: string;
  question: string;
  options?: string[];
  required: boolean;
}

export interface QAResponse {
  question_id: string;
  task_id: string;
  answer: string;
  responded_at: string;
}

// Memory Types
export interface MemoryFile {
  path: string;
  title: string;
  content: string;
  links: string[];
  created_at: string;
  updated_at: string;
  tags: string[];
}

// Q&A History (used by patterns)
export interface QAHistoryItem {
  question: string;
  answer: string;
  timestamp: string;
}

// Apple Shortcuts Webhook Input
export type ShortcutTag = 'Todo' | 'Idea' | 'Problem' | 'Note' | 'Decision';
export type ShortcutUrgency = 'Today' | 'This week' | 'This month' | 'Anytime';

export interface ShortcutTaskInput {
  Gedanke: string;
  Tag?: ShortcutTag | undefined;
  Urgency?: ShortcutUrgency | undefined;
}

export interface MCQuestion {
  question: string;
  options: {
    A: string;
    B: string;
    C: string;
    D: string;
  };
}

export interface EnrichmentResponse {
  task: EnrichedTask;
  clarifying_questions: MCQuestion[];
}

export interface BatchEnrichmentResponse {
  results: EnrichmentResponse[];
  processed_at: string;
}

// Extracted Email Task (output of email parsing)
export interface ExtractedEmailTask {
  subject: string;
  from: string;
  message_id: string;
  extracted_tasks: Array<{
    thought: string;
    is_meeting: boolean;
    attendees?: string[];
    suggested_time?: string;
  }>;
}

// Google OAuth Tokens
export interface GoogleTokens {
  access_token: string;
  refresh_token: string;
  expiry_date: number;
}

// Config Types - re-exported from config module for convenience
export type { AppConfig } from './config.js';
