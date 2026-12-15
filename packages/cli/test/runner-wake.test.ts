// A line to the Chief of Staff wakes the runner from its wait between looks, so it does not sit up to an interval.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { waitForWake, wakeRunner } from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const stateDir = () => {
  const d = mkdtempSync(join(tmpdir(), "sb-wake-"));
  dirs.push(d);
  return d;
};

describe("waking the runner", () => {
  it("ends the wait as soon as something wakes it", async () => {
    const dir = stateDir();
    const started = Date.now();
    const waiting = waitForWake(dir, 5_000);
    setTimeout(() => wakeRunner(dir), 100);

    expect(await waiting).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("waits the whole interval when nothing wakes it, and a wake from before the wait does not count", async () => {
    const dir = stateDir();
    wakeRunner(dir);
    const started = Date.now();

    expect(await waitForWake(dir, 400)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
  });
});
