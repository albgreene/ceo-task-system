/**
 * MailAgent
 * Gmail API polling for unread + important emails
 * Extracts tasks via Claude, feeds into enrichment pipeline
 */

import { google } from 'googleapis';
import { loadConfig, isConfigured } from '../../shared/config.js';
import { createLogger } from '../../shared/logger.js';
import { getStorage } from '../../memory/simple-storage.js';
import { getAuthedClient } from '../google-auth.js';
import { EnrichmentPipeline } from '../enrichment-pipeline.js';
import { getAppointmentAgent } from '../appointment/index.js';
import { screenEmail, parseEmailForTasks } from './email-parser.js';
import type { ShortcutTaskInput, MeetingRequest } from '../../shared/types.js';

const logger = createLogger({ module: 'mail-agent' });

export class MailAgent {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;

  /**
   * Start the mail agent — begins polling via Gmail API
   */
  async start(): Promise<void> {
    if (this.pollTimer) {
      logger.warn('MailAgent already running');
      return;
    }

    const config = loadConfig();
    const interval = config.MAIL_POLL_INTERVAL_MS;

    logger.info({ intervalMs: interval }, 'Starting Gmail API polling');

    this.pollTimer = setInterval(() => {
      this.poll().catch(err => {
        logger.error({ err }, 'Mail poll tick failed');
      });
    }, interval);

    // Initial poll
    await this.poll();
  }

  /**
   * Stop the mail agent
   */
  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    logger.info('MailAgent stopped');
  }

  /**
   * Poll for unread + important emails via Gmail API
   */
  private async poll(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;

    try {
      const auth = await getAuthedClient();
      const gmail = google.gmail({ version: 'v1', auth });

      // Search for unread + important messages
      const listRes = await gmail.users.messages.list({
        userId: 'me',
        q: 'is:unread is:important newer_than:1d',
        maxResults: 10,
      });

      const messages = listRes.data.messages ?? [];
      if (messages.length === 0) return;

      const storage = getStorage();
      const pipeline = new EnrichmentPipeline();

      for (const msgRef of messages) {
        if (!msgRef.id) continue;

        // Skip already processed
        const processed = await storage.isEmailProcessed(msgRef.id);
        if (processed) continue;

        // Fetch full message
        const msgRes = await gmail.users.messages.get({
          userId: 'me',
          id: msgRef.id,
          format: 'full',
        });

        const headers = msgRes.data.payload?.headers ?? [];
        const from = headers.find(h => h.name?.toLowerCase() === 'from')?.value ?? '';
        const subject = headers.find(h => h.name?.toLowerCase() === 'subject')?.value ?? '(no subject)';

        // Layer 1: Domain blocklist — instant skip
        if (this.isBlockedDomain(from)) {
          logger.debug({ from, subject }, 'Skipped email (blocked domain)');
          await storage.saveProcessedEmail(msgRef.id, []);
          continue;
        }

        const body = this.extractBody(msgRes.data);

        // Layer 2: Claude screening — is this actionable?
        const actionable = await screenEmail(from, subject, body);
        if (!actionable) {
          logger.info({ from, subject }, 'Skipped email (not actionable)');
          await storage.saveProcessedEmail(msgRef.id, []);
          continue;
        }

        logger.info({ from, subject, messageId: msgRef.id }, 'Processing actionable email');

        // Full extraction
        const extracted = await parseEmailForTasks(from, subject, body, msgRef.id);
        const taskIds: string[] = [];

        for (const extractedTask of extracted.extracted_tasks) {
          const input: ShortcutTaskInput = {
            Gedanke: `[Email from ${from}] ${extractedTask.thought}`,
            ...(extractedTask.is_meeting ? {} : { Tag: 'Todo' as const }),
            Urgency: 'This week',
          };

          try {
            const result = await pipeline.process(input);
            taskIds.push(result.task.id);

            // If it's a meeting, trigger AppointmentAgent
            if (extractedTask.is_meeting && isConfigured('calendar')) {
              const meetingRequest: MeetingRequest = {
                task_id: result.task.id,
                title: subject,
                description: extractedTask.thought,
                attendees: extractedTask.attendees ?? [],
                duration_minutes: 30,
                ...(extractedTask.suggested_time ? { preferred_times: [extractedTask.suggested_time] } : {}),
              };

              const agent = getAppointmentAgent();
              agent.proposeMeeting(meetingRequest).catch(err => {
                logger.error({ err, taskId: result.task.id }, 'Failed to propose meeting from email');
              });
            }

            logger.info({ taskId: result.task.id, isMeeting: extractedTask.is_meeting }, 'Email task processed');
          } catch (err) {
            logger.error({ err }, 'Failed to process extracted email task');
          }
        }

        // Mark as read and save
        await gmail.users.messages.modify({
          userId: 'me',
          id: msgRef.id,
          requestBody: { removeLabelIds: ['UNREAD'] },
        });
        await storage.saveProcessedEmail(msgRef.id, taskIds);
      }
    } catch (err) {
      logger.error({ err }, 'Gmail polling error');
    } finally {
      this.isPolling = false;
    }
  }

  /**
   * Check if the sender's domain is in the blocklist
   */
  private isBlockedDomain(from: string): boolean {
    const config = loadConfig();
    const blocklist = config.MAIL_BLOCKED_DOMAINS;
    if (!blocklist) return false;

    const domains = blocklist.split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
    const fromLower = from.toLowerCase();

    return domains.some(domain => fromLower.includes(`@${domain}`) || fromLower.includes(`.${domain}`));
  }

  /**
   * Extract plain text body from a Gmail message
   */
  private extractBody(message: { payload?: { body?: { data?: string | null }; parts?: Array<{ mimeType?: string | null; body?: { data?: string | null } }> } }): string {
    // Try top-level body first (simple messages)
    if (message.payload?.body?.data) {
      return Buffer.from(message.payload.body.data, 'base64url').toString('utf-8');
    }

    // Try parts (multipart messages)
    const parts = message.payload?.parts ?? [];
    const textPart = parts.find(p => p.mimeType === 'text/plain');
    if (textPart?.body?.data) {
      return Buffer.from(textPart.body.data, 'base64url').toString('utf-8');
    }

    // Fallback to HTML part
    const htmlPart = parts.find(p => p.mimeType === 'text/html');
    if (htmlPart?.body?.data) {
      const html = Buffer.from(htmlPart.body.data, 'base64url').toString('utf-8');
      // Strip HTML tags for a rough plaintext version
      return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    return '';
  }
}

let mailAgentInstance: MailAgent | null = null;

export function getMailAgent(): MailAgent {
  if (!mailAgentInstance) {
    mailAgentInstance = new MailAgent();
  }
  return mailAgentInstance;
}
