/**
 * Email Parser
 * Two-stage: cheap screening → full extraction
 */

import Anthropic from '@anthropic-ai/sdk';
import { loadConfig } from '../../shared/config.js';
import { createLogger } from '../../shared/logger.js';
import type { ExtractedEmailTask } from '../../shared/types.js';

const logger = createLogger({ module: 'email-parser' });

/**
 * Stage 1: Cheap screening — is this email actionable?
 * Returns true only if the email contains something the CEO needs to act on.
 */
export async function screenEmail(
  from: string,
  subject: string,
  body: string,
): Promise<boolean> {
  const config = loadConfig();
  const claude = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });

  const response = await claude.messages.create({
    model: config.CLAUDE_MODEL,
    max_tokens: 10,
    messages: [
      {
        role: 'user',
        content: `You are a CEO assistant. Decide if this email requires the CEO's attention or action.

From: ${from}
Subject: ${subject}
Body preview: ${body.slice(0, 500)}

Automated notifications, marketing, newsletters, build logs, error alerts from dev tools, deployment status emails, and workflow notifications are NOT actionable.

Only emails from real people requesting something, proposing meetings, or raising issues that need a decision are actionable.

Reply with ONLY "yes" or "no".`,
      },
    ],
  });

  const content = response.content[0];
  if (!content || content.type !== 'text') return false;

  const answer = content.text.trim().toLowerCase();
  logger.debug({ from, subject, actionable: answer }, 'Email screening result');
  return answer.startsWith('yes');
}

/**
 * Stage 2: Full extraction — parse actionable tasks from email
 */
export async function parseEmailForTasks(
  from: string,
  subject: string,
  body: string,
  messageId: string,
): Promise<ExtractedEmailTask> {
  const config = loadConfig();
  const claude = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });

  const response = await claude.messages.create({
    model: config.CLAUDE_MODEL,
    max_tokens: 2048,
    messages: [
      {
        role: 'user',
        content: `You are a CEO assistant. Analyze this email and extract any actionable tasks or meeting requests.

From: ${from}
Subject: ${subject}
Body:
${body.slice(0, 3000)}

Extract tasks from this email. For each task, determine:
1. A clear thought/description of what needs to be done
2. Whether it's a meeting request (is_meeting: true/false)
3. If it's a meeting, who the attendees should be
4. If it's a meeting, any suggested time

Return ONLY a valid JSON object:
{
  "extracted_tasks": [
    {
      "thought": "Clear description of the task/action needed",
      "is_meeting": false,
      "attendees": [],
      "suggested_time": null
    }
  ]
}

If there are no actionable tasks, return {"extracted_tasks": []}.
Return ONLY the JSON, no other text.`,
      },
    ],
  });

  const content = response.content[0];
  if (!content || content.type !== 'text') {
    logger.error({ messageId }, 'Unexpected Claude response in email parsing');
    return { subject, from, message_id: messageId, extracted_tasks: [] };
  }

  const jsonMatch = content.text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    logger.error({ messageId }, 'Failed to parse email tasks from Claude');
    return { subject, from, message_id: messageId, extracted_tasks: [] };
  }

  const parsed = JSON.parse(jsonMatch[0]) as { extracted_tasks: ExtractedEmailTask['extracted_tasks'] };

  return {
    subject,
    from,
    message_id: messageId,
    extracted_tasks: parsed.extracted_tasks ?? [],
  };
}
