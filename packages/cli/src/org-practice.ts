// `sb org practice`: that an org can be moved is known by moving it. The org is written out and read in in a temporary
// folder, compared, and the copy deleted. The runner does it every week (runner/src/org-practice.ts), so that what a new
// version of swarm-board forgets to take along shows long before the day of a move.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ALL_ORGS, orgFacts, SwarmBoardError } from "@swarm-board/core";
import { defaultStateDir } from "./artifacts.ts";
import { isSsh } from "./ledger-table.ts";
import { ledgerOf, tableOf } from "./open.ts";
import { differences, exportOrg, filesOf, importOrg, type OrgExport } from "./org-files.ts";

type Env = Record<string, string | undefined>;

export interface Practice {
  key: string;
  at: string;
  /** What did not come over, or why it could not be done; empty: the org can be moved as it is. */
  problems: string[];
  tasks?: number;
  events?: number;
  lastTask?: number;
  files?: OrgExport["files"];
  credentials: string[];
  warnings: string[];
}

export const practiceLog = (stateDir: string, key: string) => join(stateDir, "org-practice", `${key}.jsonl`);

/** The last practice of the org on this machine. */
export function lastPractice(stateDir: string, key: string): Practice | null {
  try {
    return JSON.parse(readFileSync(practiceLog(stateDir, key), "utf8").trim().split("\n").at(-1)!) as Practice;
  } catch {
    return null;
  }
}

/** The orgs whose ledger is on this machine, and the conversation over them. Without a table, name them. */
export function practiceKeys(env: Env): string[] {
  const table = tableOf(env);
  if (!table) return [];
  return [...Object.keys(table.orgs).filter((k) => !isSsh(table.orgs[k]!)), ...(table.entry && !isSsh(table.entry) ? [ALL_ORGS] : [])];
}

export async function practiseMove(env: Env, key: string, now = new Date()): Promise<Practice> {
  const work = mkdtempSync(join(tmpdir(), "sb-org-practice-"));
  const done = async (): Promise<Practice> => {
    const out = join(work, "out");
    const m = await exportOrg(env, key, out, [], now);
    const there = { SWARM_BOARD_DB: join(work, "there", "board.db"), SWARM_BOARD_STATE_DIR: join(work, "there"), SWARM_BOARD_ORGS_DIR: join(work, "orgs") };
    await importOrg(there, out);
    const ledger = ledgerOf(there, key);
    if (ledger?.kind !== "sqlite") throw new SwarmBoardError("validation", `${key} was read in, but is not in the table there`);
    const files = filesOf(there, key, m.facts.orgId);
    const { rows, lastTask } = m.facts;
    return {
      key, at: now.toISOString(), tasks: rows.tasks, events: rows.events, lastTask, files: m.files, credentials: m.credentials, warnings: m.warnings,
      problems: [
        ...differences(m.facts, orgFacts(ledger.path, key)!),
        ...(Object.keys(m.files) as Array<keyof typeof files>).filter((k) => m.files[k] !== files[k]).map((k) => `${k}: ${m.files[k]} / ${files[k]} files`),
      ],
    };
  };
  try {
    const practice = await done().catch((e: unknown): Practice => ({ key, at: now.toISOString(), problems: [e instanceof Error ? e.message : String(e)], credentials: [], warnings: [] }));
    const log = practiceLog(defaultStateDir(env), key);
    mkdirSync(dirname(log), { recursive: true });
    appendFileSync(log, `${JSON.stringify(practice)}\n`);
    return practice;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
