import { defineConfig } from 'vitest/config';
import { config as loadDotenv } from 'dotenv';
import path from 'path';

// Load .env.local from project root (real keys when available)
loadDotenv({ path: path.resolve(process.cwd(), '../../.env.local') });

// SKIP_ENV_VALIDATION=1 is the documented escape hatch in env.ts for test environments.
// Without this, tests fail at module import when API keys aren't set locally.
// [INTERVIEW ANCHOR] "Fail Fast" at startup is correct for production. For unit tests,
// we bypass startup validation — the individual tests mock any external calls anyway.
process.env['SKIP_ENV_VALIDATION'] = '1';

export default defineConfig({
  test: {
    environment: 'node',
  },
});
