/**
 * Global test setup
 * Runs before all tests
 */

import { beforeAll, afterAll, afterEach } from 'vitest';

// Set test environment
process.env['NODE_ENV'] = 'test';

beforeAll(() => {
  // Global setup before all tests
});

afterEach(() => {
  // Cleanup after each test
});

afterAll(() => {
  // Global cleanup after all tests
});
