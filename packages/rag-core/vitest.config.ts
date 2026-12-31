import { configDefaults, defineConfig } from 'vitest/config';

// Default tests never load local credentials or include the network smoke test.
// Package scripts force 0 for test and 1 for test:live, so an inherited live flag
// cannot turn the default test/check commands into a network run.
process.env['AI_PROVIDER'] ??= 'groq';
const dbTests = process.env['NIMBUS_TEST_PGVECTOR'] === '1';
const liveTests = process.env['NIMBUS_LIVE_TESTS'] === '1';

// SKIP_ENV_VALIDATION=1 is the documented escape hatch in env.ts for test environments.
// Without this, tests fail at module import when API keys aren't set locally.
// [INTERVIEW ANCHOR] "Fail Fast" at startup is correct for production. For unit tests,
// we bypass startup validation — the individual tests mock any external calls anyway.
process.env['SKIP_ENV_VALIDATION'] = '1';

export default defineConfig({
  test: {
    environment: 'node',
    include: dbTests ? ['__tests__/disposable-db.integration.ts'] : liveTests ? ['__tests__/smoke.test.ts'] : configDefaults.include,
    exclude: liveTests
      ? configDefaults.exclude
      : [...configDefaults.exclude, '**/smoke.test.ts'],
  },
});
