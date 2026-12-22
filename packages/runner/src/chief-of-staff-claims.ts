// What the Chief of Staff says it did, against what the ledger shows it did in that call: "渡しました" is backed by the
// route (the message became a comment on the task); "動かしました / 再開させました / 上げました…" only by an
// `sb chief-of-staff` act that ran (acts.jsonl in the call dir).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALL_ENV } from "@swarm-board/cli";

export interface Act {
  command: string;
  task: string;
  [k: string]: unknown;
}

/** Saying a message was passed on: backed by a route or an act. */
const PASSED = /渡しました|伝えました|コメントしました|書き込みました|書きました|記録しました/g;
/** Saying the task itself was changed or started: backed only by an act, and not by a comment of its own. */
const CHANGED =
  /(動かし|進め|再開(させ|し)?|起動し|始め|移し|戻し|上げ|下げ|変更し|変え|先頭に(出し|回し|し)|添付し|写し)ました|再開を指示/g;

/** The claims in `say` that nothing written in this call backs. */
export function unbackedClaims(say: string, acts: Act[], routedTo: string | null): string[] {
  const passed = acts.length > 0 || routedTo !== null ? [] : [...say.matchAll(PASSED)].map((m) => m[0]);
  const changed = acts.some((a) => !a.own) ? [] : [...say.matchAll(CHANGED)].map((m) => m[0]);
  return [...new Set([...passed, ...changed])];
}

export function noteUnbacked(say: string, claims: string[]): string {
  if (!claims.length) return say;
  return `${say}\n\n(注: この返事の「${claims.join("」「")}」は、DB への書き込みが確認できていません。実際には行われていない可能性があります)`;
}

export function recordedActsReply(acts: Act[]): string {
  return `返答の生成は途中で止まりました。ボードでは ${acts.map(({ command, task }) => `${task}（${command}）`).join("、")} の処理が記録されています。`;
}

/** A call dir for one message: the human's words (`said.txt`) that `sb chief-of-staff` checks its --said against. */
export function openCall(stateDir: string, said: string) {
  const root = join(stateDir, "chief-of-staff", "calls");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "call-"));
  writeFileSync(join(dir, "said.txt"), said);
  return {
    vars: { [CALL_ENV]: dir },
    acts: (): Act[] => readActs(dir),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function readActs(dir: string): Act[] {
  try {
    return readFileSync(join(dir, "acts.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Act);
  } catch {
    return [];
  }
}
