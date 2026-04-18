/**
 * Structured logging with Pino
 * Provides consistent logging across all agents
 */

import pino, { type Logger, type LoggerOptions } from 'pino';
import { getConfigSafe } from './config.js';

/**
 * Sensitive keys that should be redacted from logs
 */
const REDACT_PATHS = [
  'ANTHROPIC_API_KEY',
  'WEBHOOK_SECRET',
  'password',
  'secret',
  'token',
  'apiKey',
  'api_key',
  'authorization',
  'auth',
  '*.password',
  '*.secret',
  '*.token',
  '*.apiKey',
  '*.api_key',
];

/**
 * Get log level from config or default to 'info'
 */
function getLogLevel(): string {
  const config = getConfigSafe();
  return config?.LOG_LEVEL ?? 'info';
}

/**
 * Check if we're in development mode
 */
function isDevelopment(): boolean {
  const config = getConfigSafe();
  return config?.NODE_ENV === 'development';
}

/**
 * Create logger options based on environment
 */
function createLoggerOptions(): LoggerOptions {
  const level = getLogLevel();
  const isDev = isDevelopment();

  const baseOptions: LoggerOptions = {
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
  };

  // Use pretty printing in development
  if (isDev) {
    return {
      ...baseOptions,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
    };
  }

  return baseOptions;
}

/**
 * Root logger instance
 */
let rootLogger: Logger | null = null;

/**
 * Get or create the root logger
 */
function getRootLogger(): Logger {
  if (rootLogger === null) {
    rootLogger = pino(createLoggerOptions());
  }
  return rootLogger;
}

/**
 * Create a child logger with additional context
 * @param context - Context object to include in all log messages
 */
export function createLogger(context: Record<string, unknown>): Logger {
  return getRootLogger().child(context);
}

/**
 * Create a logger for a specific agent
 * @param agentName - Name of the agent
 */
export function createAgentLogger(agentName: string): Logger {
  return createLogger({ agent: agentName });
}

/**
 * Create a logger with a request ID for tracing
 * @param requestId - Unique request identifier
 * @param context - Additional context
 */
export function createRequestLogger(
  requestId: string,
  context: Record<string, unknown> = {}
): Logger {
  return createLogger({ requestId, ...context });
}

/**
 * Default logger instance for general use
 */
export const logger = {
  /**
   * Log debug message
   */
  debug(msg: string, ...args: unknown[]): void {
    getRootLogger().debug(args.length > 0 ? args[0] : {}, msg);
  },

  /**
   * Log info message
   */
  info(msg: string, ...args: unknown[]): void {
    getRootLogger().info(args.length > 0 ? args[0] : {}, msg);
  },

  /**
   * Log warning message
   */
  warn(msg: string, ...args: unknown[]): void {
    getRootLogger().warn(args.length > 0 ? args[0] : {}, msg);
  },

  /**
   * Log error message
   */
  error(msg: string, ...args: unknown[]): void {
    getRootLogger().error(args.length > 0 ? args[0] : {}, msg);
  },

  /**
   * Log fatal message
   */
  fatal(msg: string, ...args: unknown[]): void {
    getRootLogger().fatal(args.length > 0 ? args[0] : {}, msg);
  },

  /**
   * Get the underlying Pino logger
   */
  getPino(): Logger {
    return getRootLogger();
  },
};

/**
 * Reset logger (for testing)
 */
export function resetLogger(): void {
  rootLogger = null;
}

/**
 * Log levels for reference
 */
export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
