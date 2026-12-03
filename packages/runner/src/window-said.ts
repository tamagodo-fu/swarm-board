// Lines the human typed in the herdr tab's Chief of Staff chat. The chat answers them itself, so the Inbox Chief of Staff
// must not answer them again. The mark is written before the line enters the org conversation, so the Inbox
// Chief of Staff can never see the line without it.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const markOf = (stateDir: string, orgKey: string, body: string) =>
  join(stateDir, "chief-of-staff", "chat", `${orgKey}-said`, createHash("sha256").update(body).digest("hex"));

export function markSaidInWindow(stateDir: string, orgKey: string, body: string): void {
  const mark = markOf(stateDir, orgKey, body);
  mkdirSync(join(mark, ".."), { recursive: true });
  writeFileSync(mark, "");
}

/** True (once) when the line was typed in the herdr chat. */
export function takeSaidInWindow(stateDir: string, orgKey: string, body: string): boolean {
  const mark = markOf(stateDir, orgKey, body);
  if (!existsSync(mark)) return false;
  rmSync(mark, { force: true });
  return true;
}
