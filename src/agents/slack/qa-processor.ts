import Anthropic from '@anthropic-ai/sdk';
import { loadConfig } from '../../shared/config.js';
import { createLogger } from '../../shared/logger.js';
import { getStorage } from '../../memory/simple-storage.js';
import { getSlackAgent } from './slack-agent.js';
import { isConfigured } from '../../shared/config.js';
import type { EnrichedTask, MCQuestion } from '../../shared/types.js';

const logger = createLogger({ module: 'slack-qa' });

export class QAProcessor {
  private claude: Anthropic;
  private completionTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor() {
    const config = loadConfig();
    this.claude = new Anthropic({
      apiKey: config.ANTHROPIC_API_KEY,
    });
  }

  private logToSheets(task: EnrichedTask): void {
    if (!isConfigured('sheets')) return;
    import('../sheets/sheets-agent.js').then(({ getSheetsAgent }) => {
      getSheetsAgent().logCompletedTask(task).catch(err => {
        logger.error({ err, taskId: task.id }, 'Failed to log completed task to Sheets');
      });
    }).catch(err => {
      logger.error({ err }, 'Failed to import SheetsAgent');
    });
  }

  private scheduleAutoComplete(taskId: string): void {
    const existing = this.completionTimers.get(taskId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(async () => {
      this.completionTimers.delete(taskId);
      const storage = getStorage();
      const task = await storage.getTaskById(taskId);
      if (task && task.status !== 'completed') {
        const completedTask = { ...task, status: 'completed' as const };
        await storage.saveTask(completedTask);
        logger.info({ taskId }, 'Task auto-completed after 5 minute timeout');
        this.logToSheets(completedTask);
      }
    }, 5 * 60 * 1000);

    this.completionTimers.set(taskId, timer);
  }

  async processThreadReplies(taskId: string): Promise<{ updated: boolean; task: EnrichedTask | null }> {
    const storage = getStorage();
    const threadInfo = await storage.getSlackThread(taskId);

    if (!threadInfo) {
      logger.warn({ taskId }, 'No Slack thread found for task');
      return { updated: false, task: null };
    }

    const task = await storage.getTaskById(taskId);
    if (!task) {
      logger.warn({ taskId }, 'Task not found');
      return { updated: false, task: null };
    }

    if (task.status === 'completed') {
      logger.info({ taskId }, 'Task already completed, ignoring reply');
      return { updated: false, task };
    }

    const slack = getSlackAgent();
    const replies = await slack.getThreadReplies(threadInfo.threadTs, threadInfo.channel);

    if (replies.length === 0) {
      return { updated: false, task };
    }

    const userReplies = replies.filter(r => !r.isBot);

    const replyTexts = replies.map(r => r.text);
    const config = loadConfig();
    const patterns = await storage.getPatterns();
    const hasEnoughContext = patterns.length >= 5 || userReplies.length >= 3;

    const response = await this.claude.messages.create({
      model: config.CLAUDE_MODEL,
      max_tokens: 2048,
      messages: [
        {
          role: 'user',
          content: `You are a CEO assistant. The decision maker has been answering questions about this task in a Slack thread.

Original task:
${JSON.stringify(task, null, 2)}

Full conversation thread:
${replyTexts.map((r, i) => `${i + 1}. ${r}`).join('\n')}

IMPORTANT: If the latest message is a single letter (A, B, C, D, or E) or starts with a letter followed by a period/dot, it is an answer to a multiple-choice question — NOT a conversational closer. Treat it as task input and process it accordingly.

Only if the latest message is a clear conversational closer — something like "thanks", "perfect", "got it", "looks good", "all set", an explicit acknowledgement of the plan, or any other unambiguous sign they're done — then return ONLY: {"conversation_ended": true}

${hasEnoughContext ? `You now have ENOUGH context to produce a refined task with concrete next steps and a decision template (if applicable). Summarize what you've learned and present a clear plan.` : `You still need more context. Based on what the decision maker said, ask ONE more follow-up multiple-choice question to narrow things down. Keep it conversational and direct — don't restate everything they already told you.`}

Return a JSON object with:
{
  "conversation_ended": false,
  "follow_up_message": "${hasEnoughContext ? 'A short confirmation of what you now understand, leading into the plan.' : 'A short, natural follow-up that acknowledges their answer and leads into the next question. 1 sentence max.'}",
  "updated_description": "Refined description based on the conversation",
  "updated_next_steps": [${hasEnoughContext ? '"concrete action steps based on what you now know"' : ''}],
  "updated_stakeholders": [${hasEnoughContext ? '"people identified from the conversation"' : ''}],
  "new_confidence": ${hasEnoughContext ? '60-90' : '25-50'},
  "ready_for_plan": ${hasEnoughContext},
  "next_question": ${hasEnoughContext ? 'null' : '{"question": "the next most important question", "options": {"A": "...", "B": "...", "C": "...", "D": "..."}}'},
  "learned_patterns": [{"question": "question asked", "answer": "decision maker answer", "insight": "what we learned"}]
}

Return ONLY the JSON, no other text.`,
        },
      ],
    });

    const content = response.content[0];
    if (!content || content.type !== 'text') {
      logger.error('Unexpected Claude response in QA processing');
      return { updated: false, task };
    }

    const jsonMatch = content.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      logger.error('Failed to parse QA refinement from Claude');
      return { updated: false, task };
    }

    const refinement = JSON.parse(jsonMatch[0]) as Record<string, unknown>;

    if (refinement['conversation_ended'] === true) {
      const completedTask: EnrichedTask = { ...task, status: 'completed' };
      await storage.saveTask(completedTask);
      this.completionTimers.delete(taskId);
      logger.info({ taskId }, 'Conversation ended by user, task completed');
      this.logToSheets(completedTask);
      return { updated: true, task: completedTask };
    }

    const readyForPlan = refinement['ready_for_plan'] as boolean;

    const updatedTask: EnrichedTask = {
      ...task,
      assumptions: (refinement['follow_up_message'] as string) ?? task.assumptions,
      description: (refinement['updated_description'] as string) ?? task.description,
      next_steps: (refinement['updated_next_steps'] as string[]) ?? task.next_steps,
      stakeholders: (refinement['updated_stakeholders'] as string[]) ?? task.stakeholders,
      enrichment_confidence: (refinement['new_confidence'] as number) ?? task.enrichment_confidence,
      status: 'awaiting_response',
      enriched_at: new Date().toISOString(),
    };

    await storage.saveTask(updatedTask);

    const learnedPatterns = (refinement['learned_patterns'] as Array<{ question: string; answer: string; insight: string }>) ?? [];
    if (learnedPatterns.length > 0) {
      await storage.savePattern({
        taskType: task.type,
        contextProvided: learnedPatterns.map(p => ({
          question: p.question,
          answer: p.answer,
          timestamp: new Date().toISOString(),
        })),
        enrichmentGaps: [],
        timestamp: new Date().toISOString(),
      });
      logger.info({ taskId, patterns: learnedPatterns.length }, 'Saved learned patterns from Q&A');
    }

    const followUpMessage = (refinement['follow_up_message'] as string) ?? '';
    const nextQuestion = refinement['next_question'] as Record<string, unknown> | null;

    if (readyForPlan) {
      const nextSteps = (refinement['updated_next_steps'] as string[]) ?? [];
      const stakeholders = (refinement['updated_stakeholders'] as string[]) ?? [];

      let planMsg = `:white_check_mark: ${followUpMessage}`;

      if (nextSteps.length > 0) {
        planMsg += `\n\n*Next Steps:*\n${nextSteps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;
      }
      if (stakeholders.length > 0) {
        planMsg += `\n\n*Stakeholders:* ${stakeholders.join(', ')}`;
      }

      await slack.postFollowUp(threadInfo.threadTs, planMsg, threadInfo.channel);

      this.scheduleAutoComplete(taskId);
    } else if (
      nextQuestion &&
      typeof nextQuestion === 'object' &&
      typeof nextQuestion['question'] === 'string' &&
      nextQuestion['options'] &&
      typeof nextQuestion['options'] === 'object'
    ) {
      const mcq: MCQuestion = {
        question: nextQuestion['question'] as string,
        options: nextQuestion['options'] as { A: string; B: string; C: string; D: string },
      };

      const optionsText = [
        `*A.* ${mcq.options.A}`,
        `*B.* ${mcq.options.B}`,
        `*C.* ${mcq.options.C}`,
        `*D.* ${mcq.options.D}`,
        `*E.* _Type your own answer_`,
      ].join('\n');

      const followUpMsg = `${followUpMessage}\n\n*${mcq.question}*\n${optionsText}`;

      await slack.postFollowUp(threadInfo.threadTs, followUpMsg, threadInfo.channel);

      // Store the MCQ on the task so next round knows what A/B/C/D meant
      Object.assign(updatedTask, { last_mcq: mcq });
      await storage.saveTask(updatedTask);

    } else {
      // Fallback: Claude returned neither a plan nor a valid question — post whatever follow-up text we have
      const fallbackMsg = followUpMessage || `Got it. Could you tell me more about what you need for this task?`;
      await slack.postFollowUp(threadInfo.threadTs, fallbackMsg, threadInfo.channel);
      logger.warn({ taskId, readyForPlan, nextQuestion }, 'No plan or valid MCQ returned by Claude, posted fallback');
    }

    logger.info({ taskId, newConfidence: updatedTask.enrichment_confidence, ready: readyForPlan }, 'Task refined from Q&A');
    return { updated: true, task: updatedTask };
  }
}

let qaProcessorInstance: QAProcessor | null = null;

export function getQAProcessor(): QAProcessor {
  if (!qaProcessorInstance) {
    qaProcessorInstance = new QAProcessor();
  }
  return qaProcessorInstance;
}
