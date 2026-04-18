/**
 * Configuration system tests
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  loadConfig,
  resetConfig,
  ConfigError,
  expandPath,
  isConfigured,
  getConfigSafe,
  ConfigSchema,
} from '../../../src/shared/config.js';

describe('Configuration System', () => {
  // Store original env
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Reset config singleton before each test
    resetConfig();
  });

  afterEach(() => {
    // Restore original env
    process.env = { ...originalEnv };
    resetConfig();
  });

  describe('loadConfig', () => {
    it('should load valid configuration', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key-12345';
      process.env['NODE_ENV'] = 'test';

      const config = loadConfig();

      expect(config.ANTHROPIC_API_KEY).toBe('sk-ant-test-key-12345');
      expect(config.NODE_ENV).toBe('test');
    });

    it('should use default values when not provided', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';

      const config = loadConfig();

      expect(config.WEBHOOK_PORT).toBe(3000);
      expect(config.IMAP_PORT).toBe(993);
      expect(config.MEMORY_PATH).toBe('~/.claude/ceo-pipeline');
      expect(config.LOG_LEVEL).toBe('info');
    });

    it('should throw ConfigError when required field is missing', () => {
      delete process.env['ANTHROPIC_API_KEY'];

      expect(() => loadConfig()).toThrow(ConfigError);
    });

    it('should throw ConfigError with descriptive message', () => {
      delete process.env['ANTHROPIC_API_KEY'];

      try {
        loadConfig();
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        const configError = error as ConfigError;
        expect(configError.message).toContain('ANTHROPIC_API_KEY');
        expect(configError.errors.length).toBeGreaterThan(0);
      }
    });

    it('should cache config on subsequent calls', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';

      const config1 = loadConfig();
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-different-key';
      const config2 = loadConfig();

      expect(config1).toBe(config2); // Same reference
      expect(config2.ANTHROPIC_API_KEY).toBe('sk-ant-test-key'); // Original value
    });

    it('should reload config when forceReload is true', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
      const config1 = loadConfig();

      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-new-key';
      const config2 = loadConfig(true);

      expect(config2.ANTHROPIC_API_KEY).toBe('sk-ant-new-key');
    });

    it('should coerce string numbers to numbers', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
      process.env['WEBHOOK_PORT'] = '8080';
      process.env['IMAP_PORT'] = '143';

      const config = loadConfig();

      expect(config.WEBHOOK_PORT).toBe(8080);
      expect(typeof config.WEBHOOK_PORT).toBe('number');
      expect(config.IMAP_PORT).toBe(143);
    });

    it('should validate NODE_ENV enum', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
      process.env['NODE_ENV'] = 'invalid';

      expect(() => loadConfig()).toThrow(ConfigError);
    });

    it('should validate LOG_LEVEL enum', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
      process.env['LOG_LEVEL'] = 'trace'; // Invalid

      expect(() => loadConfig()).toThrow(ConfigError);
    });
  });

  describe('getConfigSafe', () => {
    it('should return config when valid', () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';

      const config = getConfigSafe();

      expect(config).not.toBeNull();
      expect(config?.ANTHROPIC_API_KEY).toBe('sk-ant-test-key');
    });

    it('should return null when invalid', () => {
      delete process.env['ANTHROPIC_API_KEY'];

      const config = getConfigSafe();

      expect(config).toBeNull();
    });
  });

  describe('isConfigured', () => {
    beforeEach(() => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-key';
    });

    it('should return true when claude is configured', () => {
      expect(isConfigured('claude')).toBe(true);
    });

    it('should return false when email is not configured', () => {
      expect(isConfigured('email')).toBe(false);
    });

    it('should return true when email is fully configured', () => {
      process.env['IMAP_HOST'] = 'imap.gmail.com';
      process.env['IMAP_USER'] = 'test@gmail.com';
      process.env['IMAP_PASSWORD'] = 'password';
      resetConfig();

      expect(isConfigured('email')).toBe(true);
    });

    it('should return false when calendar is not configured', () => {
      expect(isConfigured('calendar')).toBe(false);
    });

    it('should return true when calendar is configured', () => {
      process.env['GOOGLE_CLIENT_ID'] = 'client-id';
      process.env['GOOGLE_CLIENT_SECRET'] = 'client-secret';
      resetConfig();

      expect(isConfigured('calendar')).toBe(true);
    });

    it('should return false when webhook secret is empty', () => {
      expect(isConfigured('webhook')).toBe(false);
    });

    it('should return true when webhook is configured', () => {
      process.env['WEBHOOK_SECRET'] = 'a'.repeat(32);
      resetConfig();

      expect(isConfigured('webhook')).toBe(true);
    });
  });

  describe('expandPath', () => {
    it('should expand ~ to home directory', () => {
      const home = process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
      const expanded = expandPath('~/test/path');

      expect(expanded).toContain(home);
      expect(expanded).toContain('test');
      expect(expanded).toContain('path');
      expect(expanded).not.toContain('~');
    });

    it('should resolve relative paths', () => {
      const expanded = expandPath('./relative/path');

      expect(expanded).toContain('relative');
      expect(expanded).toContain('path');
      expect(expanded.startsWith('/')).toBe(true); // Absolute path
    });

    it('should keep absolute paths as-is', () => {
      const expanded = expandPath('/absolute/path');

      expect(expanded).toBe('/absolute/path');
    });
  });

  describe('ConfigError', () => {
    it('should format errors correctly', () => {
      const errors = [
        { path: ['ANTHROPIC_API_KEY'], message: 'Required', code: 'invalid_type' as const, expected: 'string', received: 'undefined' },
        { path: ['WEBHOOK_PORT'], message: 'Expected number', code: 'invalid_type' as const, expected: 'number', received: 'string' },
      ];

      const error = new ConfigError('Test error', errors);
      const formatted = error.formatErrors();

      expect(formatted).toContain('ANTHROPIC_API_KEY');
      expect(formatted).toContain('WEBHOOK_PORT');
      expect(formatted).toContain('Required');
    });
  });

  describe('ConfigSchema', () => {
    it('should export the schema for external validation', () => {
      expect(ConfigSchema).toBeDefined();
      expect(ConfigSchema.parse).toBeDefined();
    });
  });
});
