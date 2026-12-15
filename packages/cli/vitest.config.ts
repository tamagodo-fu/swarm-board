import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // HOME and the ledger are throwaway: no test reaches the person's own (see the file)
    setupFiles: ["../../test-isolation.ts"],
    // a throwaway Postgres cluster, shared with core's suite (skips with a reason if initdb is missing)
    globalSetup: ["../core/test/support/pg-global-setup.ts"],
    include: ["test/**/*.test.ts"],
    hookTimeout: 60000,
    testTimeout: 20000,
  },
});
