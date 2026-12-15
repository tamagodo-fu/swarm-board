import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // HOME and the ledger are throwaway: no test reaches the person's own (see the file)
    setupFiles: ["../../test-isolation.ts"],
    include: ["test/**/*.test.ts"],
    globalSetup: ["./test/build.ts"],
    testTimeout: 30000,
    hookTimeout: 60000,
    fileParallelism: false,
    // the screen follows the ledger through SSE: give a change a few seconds to arrive
    expect: { poll: { timeout: 5000 } },
  },
});
