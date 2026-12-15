import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // HOME and the ledger are throwaway: no test reaches the person's own (see the file)
    setupFiles: ["../../test-isolation.ts"],
    globalSetup: ["./test/support/pg-global-setup.ts"],
    include: ["test/**/*.test.ts"],
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
