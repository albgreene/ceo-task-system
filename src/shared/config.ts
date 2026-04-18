/**
 * Configuration management with Zod validation
 * Loads and validates environment variables
 */

import { config as loadEnv } from 'dotenv';
import { z } from 'zod';
import { resolve } from 'path';
import { existsSync } from 'fs';

// Load .env file if it exists
const envPath = resolve(process.cwd(), '.env');
if (existsSync(envPath)) {
  loadEnv({ path: envPath });
}

/**
 * Configuration schema with validation rules
 */
export const ConfigSchema = z.object({
  // Environment
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  // Claude API
  ANTHROPIC_API_KEY: z.string().default(''),
  CLAUDE_MODEL: z.string().default('claude-sonnet-4-20250514'),

  // Email (IMAP)
  IMAP_HOST: z.string().default(''),
  IMAP_PORT: z.coerce.number().default(993),
  IMAP_USER: z.string().default(''),
  IMAP_PASSWORD: z.string().default(''),

  // Google Calendar OAuth
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_REDIRECT_URI: z.string().default('http://localhost:3000/oauth/callback'),
  GOOGLE_REFRESH_TOKEN: z.string().default(''),

  // Mail Agent
  MAIL_POLL_INTERVAL_MS: z.coerce.number().default(60000),
  MAIL_BLOCKED_DOMAINS: z.string().default(''),  // Comma-separated: replit.com,make.com

  // Google Sheets
  GOOGLE_SHEET_ID: z.string().default(''),
  SHEETS_POLL_INTERVAL_MS: z.coerce.number().default(60000),

  // Slack
  SLACK_BOT_TOKEN: z.string().default(''),
  SLACK_CHANNEL_ID: z.string().default(''),
  SLACK_SIGNING_SECRET: z.string().default(''),

  // Webhook Server
  WEBHOOK_PORT: z.coerce.number().default(3000),
  WEBHOOK_SECRET: z.string().default(''), // Validated at runtime when webhook is used

  // Memory System
  MEMORY_PATH: z.string().default('~/.claude/ceo-pipeline'),

  // Logging
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

/**
 * Configuration validation error with helpful messages
 */
export class ConfigError extends Error {
  constructor(
    message: string,
    public readonly errors: z.ZodError['errors']
  ) {
    super(message);
    this.name = 'ConfigError';
  }

  /**
   * Format errors for display
   */
  formatErrors(): string {
    return this.errors
      .map((err) => {
        const path = err.path.join('.');
        return `  - ${path}: ${err.message}`;
      })
      .join('\n');
  }
}

// Singleton config instance
let configInstance: AppConfig | null = null;

/**
 * Load and validate configuration from environment variables
 * @param forceReload - Force reload even if already loaded (useful for testing)
 * @returns Validated configuration object
 * @throws ConfigError if validation fails
 */
export function loadConfig(forceReload = false): AppConfig {
  if (configInstance !== null && !forceReload) {
    return configInstance;
  }

  const result = ConfigSchema.safeParse(process.env);

  if (!result.success) {
    const error = new ConfigError(
      'Configuration validation failed:\n' + formatZodErrors(result.error),
      result.error.errors
    );
    throw error;
  }

  configInstance = result.data;
  return configInstance;
}

/**
 * Get config without throwing - returns null if invalid
 * Useful for optional config checks
 */
export function getConfigSafe(): AppConfig | null {
  try {
    return loadConfig();
  } catch {
    return null;
  }
}

/**
 * Check if a specific config section is configured
 */
export function isConfigured(section: 'email' | 'calendar' | 'webhook' | 'claude' | 'slack' | 'sheets'): boolean {
  const config = getConfigSafe();
  if (config === null) return false;

  switch (section) {
    case 'email':
      return config.GOOGLE_CLIENT_ID !== '' && config.GOOGLE_CLIENT_SECRET !== '';
    case 'calendar':
      return config.GOOGLE_CLIENT_ID !== '' && config.GOOGLE_CLIENT_SECRET !== '';
    case 'webhook':
      return config.WEBHOOK_SECRET.length >= 32;
    case 'claude':
      return config.ANTHROPIC_API_KEY !== '';
    case 'slack':
      return config.SLACK_BOT_TOKEN !== '' && config.SLACK_CHANNEL_ID !== '';
    case 'sheets':
      return config.GOOGLE_SHEET_ID !== '' && config.GOOGLE_CLIENT_ID !== '' && config.GOOGLE_CLIENT_SECRET !== '';
  }
}

/**
 * Expand ~ to home directory in paths
 */
export function expandPath(path: string): string {
  if (path.startsWith('~/')) {
    const home = process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
    return resolve(home, path.slice(2));
  }
  return resolve(path);
}

/**
 * Get the expanded memory path
 */
export function getMemoryPath(): string {
  const config = loadConfig();
  return expandPath(config.MEMORY_PATH);
}

/**
 * Format Zod errors for display
 */
function formatZodErrors(error: z.ZodError): string {
  return error.errors
    .map((err) => {
      const path = err.path.join('.') || 'root';
      return `  - ${path}: ${err.message}`;
    })
    .join('\n');
}

/**
 * Reset config (for testing)
 */
export function resetConfig(): void {
  configInstance = null;
}
