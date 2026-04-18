import { WebClient } from '@slack/web-api';
import { loadConfig, isConfigured } from '../../shared/config.js';
import { createLogger } from '../../shared/logger.js';
import { getStorage } from '../../memory/simple-storage.js';
import type { EnrichedTask, MCQuestion } from '../../shared/types.js';

const logger = createLogger({ module: 'slack-agent' });

export interface SlackPostResult {
  channel: string;
  ts: string;
  taskId: string;
}

export interface ThreadReply {
  text: string;
  user: string;
  ts: string;
  isBot: boolean;
}

export class SlackAgent {
  private client: WebClient;
  private channelId: string;

  constructor() {
    const config = loadConfig();
    this.client = new WebClient(config.SLACK_BOT_TOKEN);
    this.channelId = config.SLACK_CHANNEL_ID;
  }

  async postEnrichedTask(task: EnrichedTask, clarifyingQuestions: MCQuestion[]): Promise<SlackPostResult | null> {
    if (!isConfigured('slack')) {
      logger.warn('Slack not configured, skipping post');
      return null;
    }

    const blocks = this.buildTaskBlocks(task, clarifyingQuestions);

    try {
      const result = await this.client.chat.postMessage({
        channel: this.channelId,
        text: `New task: ${task.title}`,
        blocks: blocks as any,
      });

      if (!result.ts) {
        logger.error('Slack postMessage returned no timestamp');
        return null;
      }

      const postResult: SlackPostResult = {
        channel: result.channel as string,
        ts: result.ts,
        taskId: task.id,
      };

      const storage = getStorage();
      await storage.saveSlackThread(task.id, postResult.ts, postResult.channel);

      logger.info({ taskId: task.id, ts: result.ts }, 'Posted task to Slack');
      return postResult;
    } catch (err) {
      logger.error({ err }, 'Failed to post to Slack');
      return null;
    }
  }

  async getThreadReplies(threadTs: string, channel?: string): Promise<ThreadReply[]> {
    try {
      const result = await this.client.conversations.replies({
        channel: channel ?? this.channelId,
        ts: threadTs,
      });

      const messages = result.messages ?? [];
      return messages
        .filter(m => m.ts !== threadTs)
        .map(m => ({
          text: m.text ?? '',
          user: m.user ?? 'unknown',
          ts: m.ts ?? '',
          isBot: m.bot_id !== undefined,
        }));
    } catch (err) {
      logger.error({ err }, 'Failed to fetch thread replies');
      return [];
    }
  }

  async postFollowUp(threadTs: string, message: string, channel?: string): Promise<void> {
    try {
      await this.client.chat.postMessage({
        channel: channel ?? this.channelId,
        thread_ts: threadTs,
        text: message,
      });
    } catch (err) {
      logger.error({ err }, 'Failed to post follow-up to Slack thread');
    }
  }

  private buildTaskBlocks(task: EnrichedTask, clarifyingQuestions: MCQuestion[]): object[] {
    const urgencyEmoji: Record<string, string> = {
      critical: ':rotating_light:',
      high: ':fire:',
      medium: ':large_blue_circle:',
      low: ':white_circle:',
    };

    const typeEmoji: Record<string, string> = {
      action: ':hammer:',
      decision: ':scales:',
      information: ':mag:',
      meeting: ':calendar:',
    };

    const blocks: object[] = [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `${task.title}`,
          emoji: true,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Type:* ${typeEmoji[task.type] ?? ''} ${task.type}` },
          { type: 'mrkdwn', text: `*Urgency:* ${urgencyEmoji[task.urgency] ?? ''} ${task.urgency}` },
        ],
      },
    ];

    if (task.assumptions) {
      blocks.push(
        { type: 'divider' },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: task.assumptions,
          },
        },
      );
    }

    const isHighConfidence = task.enrichment_confidence >= 60;

    if (isHighConfidence) {
      if (task.next_steps.length > 0) {
        blocks.push({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*Next Steps:*\n${task.next_steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
          },
        });
      }

      if (task.stakeholders.length > 0) {
        blocks.push({
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*Stakeholders:* ${task.stakeholders.join(', ')}`,
          },
        });
      }

      if (task.type === 'decision') {
        blocks.push(
          { type: 'divider' },
          {
            type: 'header',
            text: {
              type: 'plain_text',
              text: ':scales: Decision Template',
              emoji: true,
            },
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: [
                `*Decision:* ${task.title}`,
                `*Context:* ${task.description}`,
                `*Options:* Reply in this thread with your choice or additional context.`,
                `*Deadline:* ${task.potential_due_date ?? 'Not specified'}`,
              ].join('\n'),
            },
          },
        );
      }
    }

    if (clarifyingQuestions.length > 0) {
      blocks.push({ type: 'divider' });
      for (const mcq of clarifyingQuestions) {
        blocks.push(...this.buildMCQBlocks(mcq));
      }
      blocks.push({
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `_Reply in this thread: pick a letter (A/B/C/D) or type your own (E)._`,
          },
        ],
      });
    }

    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `Task ID: \`${task.id}\` | Created: ${new Date(task.created_at).toLocaleDateString()}`,
        },
      ],
    });

    return blocks;
  }

  private buildMCQBlocks(mcq: MCQuestion): object[] {
    const optionsText = [
      `*A.* ${mcq.options.A}`,
      `*B.* ${mcq.options.B}`,
      `*C.* ${mcq.options.C}`,
      `*D.* ${mcq.options.D}`,
      `*E.* _Type your own answer_`,
    ].join('\n');

    return [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${mcq.question}*\n${optionsText}`,
        },
      },
    ];
  }
}

let slackAgentInstance: SlackAgent | null = null;

export function getSlackAgent(): SlackAgent {
  if (!slackAgentInstance) {
    slackAgentInstance = new SlackAgent();
  }
  return slackAgentInstance;
}
