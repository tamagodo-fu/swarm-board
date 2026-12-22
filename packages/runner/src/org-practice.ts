// Once a week each org on this machine is moved for practice (`sb org practice`: written out, read in in a temporary
// folder, compared, deleted), so that the day it has to move nothing is found missing. While all is the same nobody is
// told: the record is in <state>/org-practice/. What differs goes to the org's Inbox as one card.
import { fileURLToPath } from "node:url";
import { lastPractice, type Practice } from "@swarm-board/cli";
import { ALL_ORGS, type Store } from "@swarm-board/core";
import { CommandError, run, type Env } from "./exec.ts";
import { REPO_NAME } from "./workdir.ts";

export const PRACTICE_LABEL = "kind=org-practice";

const DAY_MS = 24 * 3600_000;
const SHOWN = 20;
const SB_BIN = fileURLToPath(new URL("../../cli/src/bin.ts", import.meta.url));

export interface OrgPracticeOptions {
  store: Store;
  stateDir: string;
  env: Env;
  /** The orgs whose ledger is on this machine, and ALL when the conversation over them is. */
  keys: string[];
  /** The project of the card: the repository of swarm-board itself. */
  project?: string;
  now?: () => Date;
  onAlert: (message: string) => void;
  practise?: (key: string) => Promise<Practice>;
}

/** In a process of its own: it reads the whole ledger, and the runner goes on meanwhile. */
async function practiseWithSb(key: string, env: Env): Promise<Practice> {
  const stdout = await run(process.execPath, [SB_BIN, "org", "practice", key, "--json"], env, { timeoutMs: 30 * 60_000 }).catch((e: unknown) => {
    if (e instanceof CommandError && e.code === 1 && e.stdout) return e.stdout; // it ran, and something differs
    throw e;
  });
  return (JSON.parse(stdout) as Practice[])[0]!;
}

export function createOrgPractice(o: OrgPracticeOptions) {
  const now = o.now ?? (() => new Date());
  const practise = o.practise ?? ((key: string) => practiseWithSb(key, o.env));
  /** When this process last tried: one that leaves no record is not tried on every tick. */
  const tried = new Map<string, number>();

  const due = (key: string): boolean => {
    const last = lastPractice(o.stateDir, key);
    const at = now().getTime();
    return !(last && at - Date.parse(last.at) < 7 * DAY_MS) && at - (tried.get(key) ?? 0) >= DAY_MS;
  };

  async function file(p: Practice): Promise<void> {
    // The conversation over every org has no Inbox of its own.
    const org = await o.store.getOrg(p.key === ALL_ORGS ? o.keys[0]! : p.key);
    if (!org) return;
    const title = p.key === ALL_ORGS ? "全 Org の会話" : p.key;
    const open = (await o.store.listTasks(org.id)).some((t) => t.labels.includes(PRACTICE_LABEL) && t.title.startsWith(title) && t.state.name !== "Done" && t.state.name !== "Canceled");
    if (open) return;
    const more = p.problems.length - SHOWN;
    await o.store.createTask(org.id, {
      title: `${title} を別の場所へ移せるかの練習で、${p.problems.length} 件合わなかった`,
      project: o.project ?? REPO_NAME,
      labels: [PRACTICE_LABEL],
      description: [
        "週に 1 回、書き出して一時フォルダで読み込み、件数・状態・ファイルを突き合わせています。今の台帳とファイルは変えていません。このままでは、移した先で次のものが欠けます(前の数が書き出したもの、後が読み込んだもの)。",
        "",
        ...p.problems.slice(0, SHOWN).map((x) => `- ${x}`),
        ...(more > 0 ? [`- ほか ${more} 件`] : []),
        "",
        `もう一度試す: \`sb org practice ${p.key}\`(記録は状態フォルダの \`org-practice/${p.key}.jsonl\`)`,
      ].join("\n"),
    });
  }

  return {
    /** Practises each org that is due, one after the other. */
    async tick(): Promise<void> {
      for (const key of o.keys.filter(due)) {
        tried.set(key, now().getTime());
        try {
          const p = await practise(key);
          if (p.problems.length) await file(p);
        } catch (e) {
          o.onAlert(`practice of moving ${key}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
  };
}
