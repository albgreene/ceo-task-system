/**
 * Stateless enrichment pipeline
 * Processes raw thoughts through: streamline() → structure() → enrich()
 */

import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'crypto';
import { loadConfig, isConfigured } from '../shared/config.js';
import { createLogger } from '../shared/logger.js';
import { getStorage, type PatternData } from '../memory/simple-storage.js';
import { getSlackAgent } from '../agents/slack/slack-agent.js';
import type {
  ShortcutTaskInput,
  StructuredTask,
  EnrichedTask,
  EnrichmentResponse,
  MCQuestion,
  MeetingRequest,
  TaskType,
  TaskUrgency,
} from '../shared/types.js';

const logger = createLogger({ module: 'enrichment-pipeline' });

/**
 * Map Apple Shortcuts urgency to system TaskUrgency.
 * Falls back to 'medium' for unknown values.
 */
function mapUrgency(raw: string | undefined): TaskUrgency {
  const map: Record<string, TaskUrgency> = {
    'Today': 'critical',
    'This week': 'high',
    'This month': 'medium',
    'Anytime': 'low',
  };
  return map[raw ?? ''] ?? 'medium';
}

export class EnrichmentPipeline {
  private claude: Anthropic;
  private storage = getStorage();

  constructor() {
    const config = loadConfig();
    this.claude = new Anthropic({
      apiKey: config.ANTHROPIC_API_KEY,
    });
  }

  /**
   * Run the full pipeline on a raw shortcut input.
   * Returns the enriched task plus any clarifying questions.
   */
  async process(input: ShortcutTaskInput): Promise<EnrichmentResponse> {
    logger.info({ thought: input.Gedanke.slice(0, 80) }, 'Starting enrichment pipeline');

    // Save raw input
    await this.storage.saveRawInput(input);

    // Step 1 – streamline
    const streamlined = await this.streamline(input.Gedanke);

    // Step 2 – structure
    const structured = await this.structure(streamlined, mapUrgency(input.Urgency));

    // Step 3 – enrich (includes clarifying questions)
    const { enriched, clarifyingQuestions } = await this.enrich(structured);

    // Store the first MCQ on the task so the QA processor knows what A/B/C/D meant
    if (clarifyingQuestions[0]) {
      Object.assign(enriched, { last_mcq: clarifyingQuestions[0] });
    }

    // Persist enriched task
    await this.storage.saveTask(enriched);

    // Post to Slack if configured
    if (isConfigured('slack')) {
      try {
        const slack = getSlackAgent();
        await slack.postEnrichedTask(enriched, clarifyingQuestions);
        logger.info({ taskId: enriched.id }, 'Posted enriched task to Slack');
      } catch (err) {
        logger.error({ err }, 'Failed to post to Slack (non-blocking)');
      }
    }

    // Post-enrichment: if meeting type and calendar configured, propose meeting
    if (enriched.type === 'meeting' && isConfigured('calendar')) {
      try {
        const { getAppointmentAgent } = await import('./appointment/index.js');
        const agent = getAppointmentAgent();
        const meetingRequest: MeetingRequest = {
          task_id: enriched.id,
          title: enriched.title,
          description: enriched.description,
          attendees: enriched.mentioned_people,
          duration_minutes: 30,
        };
        agent.proposeMeeting(meetingRequest).catch(err => {
          logger.error({ err, taskId: enriched.id }, 'Failed to propose meeting post-enrichment');
        });
      } catch (err) {
        logger.error({ err }, 'Failed to load AppointmentAgent');
      }
    }

    logger.info({ taskId: enriched.id, confidence: enriched.enrichment_confidence }, 'Pipeline complete');

    return { task: enriched, clarifying_questions: clarifyingQuestions };
  }

  /**
   * Step 1: Clean up and clarify raw CEO thought
   */
  private async streamline(raw: string): Promise<string> {
    logger.debug('streamline');

    const response = await this.callClaude([
      {
        role: 'user',
        content: `You are a CEO assistant. Clean up and clarify this raw input from the CEO. Make it concise and clear while preserving all key information.

Raw input: "${raw}"

Return only the streamlined version, nothing else.`,
      },
    ]);

    return response;
  }

  /**
   * Step 2: Convert streamlined text into a StructuredTask
   */
  private async structure(streamlined: string, urgency: TaskUrgency): Promise<StructuredTask> {
    logger.debug('structure');

    const response = await this.callClaude([
      {
        role: 'user',
        content: `You are a CEO assistant. Convert this streamlined input into a structured task.

Streamlined input: "${streamlined}"

Extract and return ONLY a valid JSON object with this structure:
{
  "title": "Short title for the task",
  "description": "Detailed description",
  "type": "action" | "decision" | "information" | "meeting",
  "mentioned_people": ["names of people mentioned"],
  "potential_due_date": "YYYY-MM-DD or null"
}

Return ONLY the JSON, no other text.`,
      },
    ]);

    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Failed to parse structured task from Claude response');
    }

    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;

    return {
      id: randomUUID(),
      title: parsed['title'] as string,
      description: parsed['description'] as string,
      type: parsed['type'] as TaskType,
      urgency,
      mentioned_people: (parsed['mentioned_people'] as string[]) ?? [],
      potential_due_date: (parsed['potential_due_date'] as string | null) ?? null,
      original_input: streamlined,
      source: 'apple_shortcut',
      created_at: new Date().toISOString(),
    };
  }

  /**
   * Step 3: Enrich with context, next steps, stakeholders, and clarifying questions
   */
  private async enrich(
    task: StructuredTask
  ): Promise<{ enriched: EnrichedTask; clarifyingQuestions: MCQuestion[] }> {
    logger.debug('enrich');

    const patterns = await this.storage.getPatterns();
    const recentTasks = await this.storage.getRecentTasks(5);
    const patternContext = this.buildPatternContext(task, patterns);

    const contextLevel = patterns.length >= 5 ? 'high' : patterns.length >= 2 ? 'medium' : 'low';

    const mcqInstruction = `Generate exactly ONE multiple-choice question with 4 options (A-D) that represent likely answers. Option E ("Type your own answer") is added automatically — do not include it.

Make the options realistic, distinct, and useful approximations so the decision maker can quickly pick the closest one.

Format the question as:
{
  "question": "the question text",
  "options": {
    "A": "first option",
    "B": "second option",
    "C": "third option",
    "D": "fourth option"
  }
}`;

    let prompt: string;

    if (contextLevel === 'low') {
      prompt = `You are a CEO assistant. You received a new task from the decision maker. You have very little context about their business, team, or preferences.

Structured task:
${JSON.stringify(task, null, 2)}

${patternContext ? `Learned patterns (limited):\n${patternContext}\n` : 'You have NO learned patterns yet.\n'}

Your ONLY job right now is to ask the decision maker to be more specific about what needs to be delivered. Do NOT make assumptions or interpret what they mean. Just acknowledge what they said briefly and prompt them to clarify.

Write a short "clarification_prompt" — a natural, conversational message that asks them to elaborate on what exactly needs to happen. Keep it to 1-2 sentences. Be direct, not corporate.

Then generate ONE multiple-choice question about the most fundamental aspect (scope, goal, timeline, etc).

${mcqInstruction}

Return a JSON object with:
{
  "clarification_prompt": "A short, direct prompt asking them to be more specific about what needs to be delivered. Don't guess or assume — just ask.",
  "context_links": [],
  "next_steps": [],
  "stakeholders": ["only people explicitly mentioned"],
  "patterns_applied": [],
  "clarifying_questions": [{"question": "...", "options": {"A": "...", "B": "...", "C": "...", "D": "..."}}]
}

Return ONLY the JSON, no other text.`;
    } else if (contextLevel === 'medium') {
      prompt = `You are a CEO assistant. You have some context from previous interactions but still need details for this specific task.

Structured task:
${JSON.stringify(task, null, 2)}

Learned patterns from previous tasks:
${patternContext}

${recentTasks.length > 0 ? `Recent similar tasks:\n${recentTasks.map(t => `- ${t.title} (${t.type}, ${t.urgency})`).join('\n')}\n` : ''}

Acknowledge what the decision maker said briefly and ask them to clarify what specifically needs to be delivered. You can reference what you've seen from past tasks, but keep it short. Then ask ONE targeted multiple-choice question.

${mcqInstruction}

Return a JSON object with:
{
  "clarification_prompt": "A short prompt asking them to specify the deliverable. Can reference past patterns briefly.",
  "context_links": ["relevant context items"],
  "next_steps": [],
  "stakeholders": ["only people explicitly mentioned"],
  "patterns_applied": ["which patterns you used"],
  "clarifying_questions": [{"question": "...", "options": {"A": "...", "B": "...", "C": "...", "D": "..."}}]
}

Return ONLY the JSON, no other text.`;
    } else {
      prompt = `You are a CEO assistant. You have good context from many previous tasks and interactions.

Structured task:
${JSON.stringify(task, null, 2)}

Learned patterns from previous tasks:
${patternContext}

${recentTasks.length > 0 ? `Recent similar tasks:\n${recentTasks.map(t => `- ${t.title} (${t.type}, ${t.urgency})`).join('\n')}\n` : ''}

You have good context from past tasks. Write a brief clarification prompt that references what you know and asks the decision maker to confirm or specify the deliverable. If there's remaining ambiguity, ask ONE multiple-choice question.

${mcqInstruction}

Return a JSON object with:
{
  "clarification_prompt": "Short prompt confirming what you think based on patterns and asking for specifics.",
  "context_links": ["relevant context items"],
  "next_steps": ["concrete action steps"],
  "stakeholders": ["people who should be involved"],
  "patterns_applied": ["which patterns you used"],
  "clarifying_questions": [{"question": "...", "options": {"A": "...", "B": "...", "C": "...", "D": "..."}}]
}

Return ONLY the JSON, no other text.`;
    }

    const response = await this.callClaude([
      {
        role: 'user',
        content: prompt,
      },
    ]);

    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Failed to parse enrichment from Claude response');
    }

    const enrichment = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    const confidence = this.calculateConfidence(patterns, recentTasks);

    const clarificationPrompt = (enrichment['clarification_prompt'] as string) ?? '';

    const enriched: EnrichedTask = {
      ...task,
      status: 'pending',
      assumptions: clarificationPrompt,
      context_links: (enrichment['context_links'] as string[]) ?? [],
      next_steps: (enrichment['next_steps'] as string[]) ?? [],
      stakeholders: (enrichment['stakeholders'] as string[]) ?? [],
      enrichment_confidence: confidence,
      patterns_applied: (enrichment['patterns_applied'] as string[]) ?? [],
      enriched_at: new Date().toISOString(),
    };

    const rawQuestions = (enrichment['clarifying_questions'] as unknown[]) ?? [];
    const clarifyingQuestions: MCQuestion[] = rawQuestions.map((q: unknown) => {
      if (typeof q === 'object' && q !== null && 'question' in q && 'options' in q) {
        return q as MCQuestion;
      }
      const text = typeof q === 'string' ? q : String(q);
      return {
        question: text,
        options: { A: 'Yes', B: 'No', C: 'Need more info', D: 'Not relevant' },
      };
    });

    return { enriched, clarifyingQuestions };
  }

  /**
   * Call the Claude API
   */
  private async callClaude(
    messages: Array<{ role: 'user' | 'assistant'; content: string }>
  ): Promise<string> {
    const config = loadConfig();
    const response = await this.claude.messages.create({
      model: config.CLAUDE_MODEL,
      max_tokens: 2048,
      messages,
    });

    const content = response.content[0];
    if (content && content.type === 'text') {
      return content.text;
    }

    throw new Error('Unexpected response type from Claude');
  }

  /**
   * Build context string from learned patterns relevant to this task type
   */
  buildPatternContext(task: StructuredTask, patterns: PatternData[]): string {
    const relevantPatterns = patterns.filter(p => p.taskType === task.type).slice(-3);

    if (relevantPatterns.length === 0) {
      return '';
    }

    return relevantPatterns
      .map(p => {
        const insights = p.contextProvided
          .map(qa => `Q: ${qa.question}\nA: ${qa.answer}`)
          .join('\n');
        return `Pattern from ${p.timestamp}:\n${insights}`;
      })
      .join('\n\n');
  }

  /**
   * Calculate enrichment confidence based on available patterns and history
   */
  calculateConfidence(patterns: PatternData[], recentTasks: EnrichedTask[]): number {
    let confidence = 20;
    confidence += Math.min(patterns.length * 8, 45);
    confidence += Math.min(recentTasks.length * 5, 20);
    return Math.min(confidence, 95);
  }
}
