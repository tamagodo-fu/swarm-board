import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // a throwaway Postgres cluster, shared with core's suite (skips with a reason if initdb is missing)
    globalSetup: ["../core/test/support/pg-global-setup.ts"],
    include: ["test/**/*.test.ts"],
    hookTimeout: 60000,
    testTimeout: 20000,
  },
});
