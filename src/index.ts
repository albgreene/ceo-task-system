/**
 * CEO Task Processing System
 *
 * Starts the Fastify webhook server that accepts raw thoughts
 * from Apple Shortcuts and enriches them via the Claude pipeline.
 * Optionally starts MailAgent (IMAP) and SheetsAgent (Google Sheets) polling.
 */

import { startServer } from './webhooks/server.js';
import { getStorage } from './memory/simple-storage.js';
import { isConfigured } from './shared/config.js';
import { logger } from './shared/logger.js';

async function main(): Promise<void> {
  // Ensure storage directories exist
  const storage = getStorage();
  await storage.initialize();

  await startServer();

  // Start MailAgent polling if email is configured
  if (isConfigured('email') && isConfigured('claude')) {
    const { getMailAgent } = await import('./agents/mail/index.js');
    const mailAgent = getMailAgent();
    mailAgent.start().catch((err: unknown) => {
      logger.error('MailAgent failed to start', err);
    });
    logger.info('MailAgent polling started');
  }

  // Start SheetsAgent polling if sheets is configured
  if (isConfigured('sheets') && isConfigured('claude')) {
    const { getSheetsAgent } = await import('./agents/sheets/sheets-agent.js');
    const sheetsAgent = getSheetsAgent();
    sheetsAgent.start();
    logger.info('SheetsAgent polling started');
  }
}

main().catch((err: unknown) => {
  logger.fatal('Failed to start', err);
  process.exit(1);
});
