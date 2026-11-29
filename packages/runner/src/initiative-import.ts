// Initiatives kept outside swarm-board: `initiatives.import.command` (tools.json) prints them as a JSON array of
// {key, name, description?, owner?, targetDate?, parentKey?}, and they are upserted by key at start and hourly.
// swarm-board only reads: nothing is written back to where they come from.
import type { ImportedInitiative, Store } from "@swarm-board/core";
import { run, type Env } from "./exec.ts";

export interface InitiativeImportOptions {
  store: Store;
  org: string;
  env: Env;
  /** Run by `sh -c` in `cwd` (the org folder). It is the person's own setting. */
  command: string;
  cwd: string;
  now?: () => Date;
  onAlert?: (message: string) => void;
  log?: (message: string) => void;
}

const EVERY_MS = 3600_000;
const TIMEOUT_MS = 2 * 60_000;
const OPTIONAL = ["description", "owner", "targetDate", "parentKey"] as const;

function parseItems(stdout: string): ImportedInitiative[] {
  const items: unknown = JSON.parse(stdout);
  if (!Array.isArray(items)) throw new Error("the output is not a JSON array");
  return items.map((raw, n): ImportedInitiative => {
    const x = (raw ?? {}) as Record<string, unknown>;
    if (typeof x.key !== "string" || typeof x.name !== "string") throw new Error(`item ${n}: key and name must be strings`);
    const bad = OPTIONAL.find((f) => x[f] !== undefined && x[f] !== null && typeof x[f] !== "string");
    if (bad) throw new Error(`item ${n}: ${bad} must be a string`);
    return { key: x.key, name: x.name, ...Object.fromEntries(OPTIONAL.map((f) => [f, (x[f] as string | undefined) ?? null])) };
  });
}

export function createInitiativeImport(opts: InitiativeImportOptions) {
  const now = opts.now ?? (() => new Date());
  let last = -Infinity;
  return {
    /** Runs the command when an hour has passed. A failure changes nothing and is alerted. */
    async tick(): Promise<void> {
      if (now().getTime() - last < EVERY_MS) return;
      last = now().getTime();
      try {
        const org = await opts.store.getOrg(opts.org);
        if (!org) throw new Error(`org not found: ${opts.org}`);
        const items = parseItems(await run("sh", ["-c", opts.command], opts.env, { cwd: opts.cwd, timeoutMs: TIMEOUT_MS }));
        const { skipped } = await opts.store.importInitiatives(org.id, items);
        if (skipped.length) opts.onAlert?.(`initiative import: keys already used by initiatives made here were skipped: ${skipped.join(", ")}`);
        opts.log?.(`initiatives: ${items.length - skipped.length} imported`);
      } catch (e) {
        opts.onAlert?.(`initiative import: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
