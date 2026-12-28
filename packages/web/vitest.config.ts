import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // HOME and the ledger are throwaway: no test reaches the person's own (see the file)
    setupFiles: ["../../test-isolation.ts"],
    include: ["test/**/*.test.ts"],
    globalSetup: ["./test/build.ts"],
    // In the run of every package, the browser tests go last and by themselves: they wait on the clock, so beside the
    // thousands of processes the other tests start, single steps ran out of time. More than three are not faster.
    maxWorkers: 3,
    sequence: { groupOrder: 1 },
    testTimeout: 30000,
    hookTimeout: 60000,
    // the screen follows the ledger through SSE: give a change a few seconds to arrive
    expect: { poll: { timeout: 5000 } },
  },
});
