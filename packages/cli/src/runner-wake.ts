// Waking the runner from its wait between looks: the server and the Slack bot write a mark when a line reaches the
// Chief of Staff, and the runner, waiting, starts its next look at once instead of at the end of its interval.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How often the waiting runner looks at the mark. */
const LOOK_MS = 200;

const wakePath = (stateDir: string) => join(stateDir, "chief-of-staff", "wake");

function mark(stateDir: string): string {
  try {
    return readFileSync(wakePath(stateDir), "utf8");
  } catch {
    return "";
  }
}

export function wakeRunner(stateDir: string): void {
  mkdirSync(join(stateDir, "chief-of-staff"), { recursive: true });
  writeFileSync(wakePath(stateDir), randomUUID());
}

/** Waits `ms`, or less when woken meanwhile (true). */
export async function waitForWake(stateDir: string, ms: number): Promise<boolean> {
  const before = mark(stateDir);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, Math.min(LOOK_MS, end - Date.now())));
    if (mark(stateDir) !== before) return true;
  }
  return false;
}
