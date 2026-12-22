// Keeps the Chief of Staff's chat tab (chief-of-staff-window.ts) open in the runner's herdr workspace. One per board.
import type { Org, Store } from "@swarm-board/core";
import { orgsOf } from "./all-orgs.ts";
import { ensureChiefOfStaffTab } from "./chief-of-staff-window.ts";
import type { Env } from "./exec.ts";
import type { Herdr } from "./herdr.ts";

export const WORKSPACE = "swarm-board";

export interface ChatTabOptions {
  store: Store;
  herdr: Herdr;
  stateDir: string;
  env: Env;
  /** What the pane of an org gets (runner.ts `orgVars`). */
  vars: (orgKey: string) => Record<string, string>;
  projectRoots?: readonly string[];
  codexOnClaudeLimit?: boolean;
  now: () => Date;
  alert: (message: string) => void;
}

export function createChatTab(o: ChatTabOptions) {
  let checked = false;

  /** The tab is looked after once per runner process, and again after herdr could not be reached (it restarted, or the
   * Mac did): a restart finds the open chat and leaves it, and a tab the human closed comes back only then. */
  async function keep(org: Org, workspace?: string): Promise<void> {
    let ws = workspace;
    // Asked on every tick, so that a herdr that stopped is noticed even while the tab was already looked after.
    if (!ws) {
      try {
        ws = (await o.herdr.listWorkspaces()).find((w) => w.label === WORKSPACE)?.workspace;
      } catch (err) {
        checked = false; // herdr is not running: look again once it is back
        throw err;
      }
    }
    if (!ws || (checked && !o.codexOnClaudeLimit)) return;
    const fallback = o.codexOnClaudeLimit ? { store: o.store, now: o.now(), onlyOnLimit: checked } : undefined;
    checked = true;
    try {
      const opened = await ensureChiefOfStaffTab(o.herdr, { workspace: ws, org, orgs: await orgsOf(o.store, org), stateDir: o.stateDir, env: o.env, vars: o.vars(org.key), projectRoots: o.projectRoots, fallback });
      if (opened?.provider === "codex") o.alert("chief of staff: Claude Code reached its usage limit, switched chat to Codex");
    } catch (err) {
      o.alert(`could not open the Chief of Staff's tab: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { keep };
}
