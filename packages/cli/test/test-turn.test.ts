import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

const TURN = join(import.meta.dirname, "../../../test-turn.ts");
const undo: Array<() => void> = [];
afterEach(() => undo.splice(0).reverse().forEach((f) => f()));

it("one full test run at a time: the next waits, and gets its turn also when the one before was killed", async () => {
  // its own temp folder: the lock of the run this test is part of is in the usual one
  const dir = mkdtempSync(join(tmpdir(), "sb-turn-"));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  const fullRun = () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `import takeTurn from ${JSON.stringify(TURN)}; await takeTurn(); console.log("RUNNING"); setInterval(() => {}, 1000);`], { env: { ...process.env, TMPDIR: dir } });
    undo.push(() => child.kill("SIGKILL"));
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    return { child, out: () => out };
  };
  const first = fullRun();
  await expect.poll(first.out, { timeout: 10_000 }).toContain("RUNNING");
  const second = fullRun();
  await expect.poll(second.out, { timeout: 10_000 }).toContain("waiting");
  expect(second.out()).not.toContain("RUNNING");

  first.child.kill("SIGKILL");

  await expect.poll(second.out, { timeout: 10_000 }).toContain("RUNNING");
});
