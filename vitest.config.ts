// `pnpm test`: every package's tests in one run, so that they share one set of workers and no core waits for the
// longest file of a package. A package's own config still decides its setup, and still runs alone:
// `pnpm --filter @swarm-board/<package> exec vitest run`.
import { statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** The longest file first, whatever its package (vitest's own order goes package by package): one started last is
 * waited for alone. By its last duration here, or by its size where a file has not run yet (a new checkout, CI). */
class LongestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const durations = files.map((f) => this.ctx.cache.getTestSpecificationResult(f)?.duration);
    const known = durations.every((d) => d !== undefined);
    const weight = new Map(files.map((f, i) => [f, known ? durations[i]! : statSync(f.moduleId).size]));
    return [...files].sort((a, b) => weight.get(b)! - weight.get(a)!);
  }
}

// Two stages. The tests of the guard, the runner and the command line start thousands of processes; beside them, steps
// of the browser tests ran out of time. So the browser tests come after them, and share the machine only with the
// packages whose tests stay in their own process. More than six workers are not faster there; a small machine (CI) gets
// vitest's usual number, one less than its cores.
const SECOND = ["core", "handoff", "mcp", "server", "slack", "web"];
const maxWorkers = Math.max(1, Math.min(6, availableParallelism() - 1));

export default defineConfig({
  test: {
    projects: [
      `packages/!(${SECOND.join("|")})/vitest.config.ts`, // every other package, a new one too
      ...SECOND.map((name) => ({
        extends: `./packages/${name}/vitest.config.ts`,
        root: `./packages/${name}`,
        test: { name: `@swarm-board/${name}`, maxWorkers, sequence: { groupOrder: 1 } },
      })),
    ],
    globalSetup: ["./test-turn.ts"],
    sequence: { sequencer: LongestFirst },
  },
});
