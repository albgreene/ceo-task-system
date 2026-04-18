/**
 * SheetsAgent
 * - Output: logs completed tasks to "Task Log" tab (9 columns)
 * - Input: polls "New Tasks" tab for manual task input, routes through pipeline
 */

import { google } from 'googleapis';
import { createHash } from 'crypto';
import { createLogger } from '../../shared/logger.js';
import { loadConfig, isConfigured } from '../../shared/config.js';
import { getAuthedClient } from '../google-auth.js';
import { getStorage } from '../../memory/simple-storage.js';
import { EnrichmentPipeline } from '../enrichment-pipeline.js';
import type { EnrichedTask, ShortcutTaskInput } from '../../shared/types.js';

const logger = createLogger({ module: 'sheets-agent' });

// Task Log columns (9): Title, Type, Description, Next Steps, Stakeholders, Due Date, Source, Mentioned People, Created
const LOG_TAB = 'Task Log';
const INPUT_TAB = 'New Tasks';
// Input tab columns: Thought, Tag (optional), Urgency (optional)

export class SheetsAgent {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;

  /**
   * Append a completed task to the "Task Log" tab
   */
  async logCompletedTask(task: EnrichedTask): Promise<void> {
    if (!isConfigured('sheets')) {
      logger.debug('Sheets not configured, skipping log');
      return;
    }

    try {
      const auth = await getAuthedClient();
      const sheets = google.sheets({ version: 'v4', auth });
      const config = loadConfig();

      const row = [
        task.title,
        task.type,
        task.description,
        task.next_steps.join('; '),
        task.stakeholders.join(', '),
        task.potential_due_date ?? '',
        task.source,
        task.mentioned_people.join(', '),
        task.created_at,
      ];

      await sheets.spreadsheets.values.append({
        spreadsheetId: config.GOOGLE_SHEET_ID,
        range: `${LOG_TAB}!A:I`,
        valueInputOption: 'USER_ENTERED',
        requestBody: { values: [row] },
      });

      logger.info({ taskId: task.id }, 'Logged completed task to Sheets');
    } catch (err) {
      logger.error({ err, taskId: task.id }, 'Failed to log task to Sheets');
    }
  }

  /**
   * Poll the "New Tasks" tab for manually entered tasks
   */
  async pollForNewTasks(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;

    try {
      if (!isConfigured('sheets') || !isConfigured('claude')) {
        return;
      }

      const auth = await getAuthedClient();
      const sheets = google.sheets({ version: 'v4', auth });
      const config = loadConfig();

      const result = await sheets.spreadsheets.values.get({
        spreadsheetId: config.GOOGLE_SHEET_ID,
        range: `${INPUT_TAB}!A:C`,
      });

      const rows = result.data.values;
      if (!rows || rows.length <= 1) return; // No data rows (row 0 is header)

      const pipeline = new EnrichmentPipeline();
      const storage = getStorage();
      const rowsToDelete: number[] = [];

      // Process data rows (skip header at index 0)
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i]!;
        const thought = (row[0] ?? '').trim();
        if (!thought) continue;

        // Dedup via content hash
        const rowHash = createHash('sha256').update(JSON.stringify(row)).digest('hex');
        const processed = await storage.isSheetRowProcessed(rowHash);
        if (processed) {
          rowsToDelete.push(i);
          continue;
        }

        const tag = ((row[1] as string | undefined) ?? '').trim() || undefined;
        const urgency = ((row[2] as string | undefined) ?? '').trim() || undefined;

        const input: ShortcutTaskInput = {
          Gedanke: thought,
          Tag: tag as ShortcutTaskInput['Tag'],
          Urgency: urgency as ShortcutTaskInput['Urgency'],
        };

        try {
          await pipeline.process(input);
          await storage.saveProcessedSheetRow(rowHash);
          rowsToDelete.push(i);
          logger.info({ thought: thought.slice(0, 60) }, 'Processed task from Sheets input');
        } catch (err) {
          logger.error({ err, row: i }, 'Failed to process Sheets input row');
        }
      }

      // Clear processed rows (delete from bottom to top to preserve indices)
      if (rowsToDelete.length > 0) {
        await this.deleteRows(sheets, config.GOOGLE_SHEET_ID, rowsToDelete);
      }
    } catch (err) {
      logger.error({ err }, 'Sheets polling error');
    } finally {
      this.isPolling = false;
    }
  }

  /**
   * Delete rows from the input tab (bottom-up to preserve indices)
   */
  private async deleteRows(
    sheets: ReturnType<typeof google.sheets>,
    spreadsheetId: string,
    rowIndices: number[],
  ): Promise<void> {
    try {
      // Get the sheet ID for the input tab
      const spreadsheet = await sheets.spreadsheets.get({ spreadsheetId });
      const inputSheet = spreadsheet.data.sheets?.find(
        s => s.properties?.title === INPUT_TAB
      );
      if (!inputSheet?.properties?.sheetId && inputSheet?.properties?.sheetId !== 0) return;

      const sheetId = inputSheet.properties.sheetId;

      // Sort descending so deletions don't shift indices
      const sorted = [...rowIndices].sort((a, b) => b - a);

      const requests = sorted.map(rowIndex => ({
        deleteDimension: {
          range: {
            sheetId,
            dimension: 'ROWS' as const,
            startIndex: rowIndex,
            endIndex: rowIndex + 1,
          },
        },
      }));

      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: { requests },
      });

      logger.info({ count: rowIndices.length }, 'Cleared processed rows from Sheets input');
    } catch (err) {
      logger.error({ err }, 'Failed to delete rows from Sheets');
    }
  }

  /**
   * Start polling for new tasks on an interval
   */
  start(): void {
    if (this.pollTimer) return;
    const config = loadConfig();
    const interval = config.SHEETS_POLL_INTERVAL_MS;

    logger.info({ intervalMs: interval }, 'Starting Sheets input polling');
    this.pollTimer = setInterval(() => {
      this.pollForNewTasks().catch(err => {
        logger.error({ err }, 'Sheets poll tick failed');
      });
    }, interval);

    // Initial poll
    this.pollForNewTasks().catch(err => {
      logger.error({ err }, 'Sheets initial poll failed');
    });
  }

  /**
   * Stop polling
   */
  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
      logger.info('Sheets polling stopped');
    }
  }
}

let sheetsAgentInstance: SheetsAgent | null = null;

export function getSheetsAgent(): SheetsAgent {
  if (!sheetsAgentInstance) {
    sheetsAgentInstance = new SheetsAgent();
  }
  return sheetsAgentInstance;
}
