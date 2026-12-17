import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests sit beside the module they test; shared test helpers live in each root's testing/ folder.
    include: ['**/*.test.ts'],
    // Agent worktrees under .claude/ hold whole copies of the repo, tests included.
    exclude: ['**/node_modules/**', 'extension/dist/**', '.claude/**'],
    pool: 'forks',
    globalSetup: ['vitest.setup.ts'],
    testTimeout: 10_000,
    coverage: {
      provider: 'v8',
      include: ['shared/**', 'helper/src/**', 'extension/src/**'],
      // Tests and their helpers, entry points that only wire modules together, and hook scripts that tests run as subprocesses (v8 cannot see those).
      exclude: ['**/*.test.ts', '**/testing/**', 'helper/src/main.ts', 'helper/src/native-host.ts'],
      reporter: ['text-summary', 'html'],
      // A floor just under the current figures, so a regression fails CI. Raise it as coverage grows.
      thresholds: { statements: 97, branches: 93, functions: 96, lines: 98 },
    },
  },
});
