// Thin wrapper over the `herdr` CLI (each call returns JSON: `{ id, result }`).
import { CommandError, run, type Env } from "./exec.ts";

export interface HerdrPlace {
  workspace: string;
  tab: string;
  pane: string;
}

interface Launch {
  cwd: string;
  label: string;
  env: Record<string, string>;
}

/** What herdr sees in a pane. `agent` is null when no agent is detected (status "unknown"). */
export interface PaneInfo {
  pane: string;
  agent: string | null;
  status: string;
}

export interface Herdr {
  /** Null when the pane does not exist. */
  getPane(pane: string): Promise<PaneInfo | null>;
  /** The argv of each process in the pane's foreground. */
  paneProcesses(pane: string): Promise<string[][]>;
  /** The last `lines` lines of the pane's terminal, as plain text. */
  readPane(pane: string, lines: number): Promise<string>;
  listWorkspaces(): Promise<Array<{ workspace: string; label: string }>>;
  /** A new workspace; its first tab and pane come with it. */
  createWorkspace(opts: Launch): Promise<HerdrPlace>;
  createTab(opts: Launch & { workspace: string }): Promise<HerdrPlace>;
  renameTab(tab: string, label: string): Promise<void>;
  /** The tab's label; null when the tab does not exist. */
  tabLabel(tab: string): Promise<string | null>;
  /** Splits `pane`; the new pane gets `1 - ratio` of the space (right or below). Returns the new pane's id. */
  splitPane(pane: string, opts: { direction: "right" | "down"; ratio: number; cwd: string }): Promise<string>;
  /** Closes the tab and the processes in its panes. */
  closeTab(tab: string): Promise<void>;
  /** Types `command` into the pane's shell and runs it. */
  runInPane(pane: string, command: string): Promise<void>;
  /**
   * Submits `text` as a prompt to the agent in `pane` (bracketed paste + Enter). Throws instead while the pane
   * shows a dialog (`blocked`): the Enter would choose its first option, "Yes" on a permission.
   */
  prompt(pane: string, text: string): Promise<void>;
  /** Sends a logical key (e.g. "esc" interrupts Claude Code / Codex) to the agent in `pane`. */
  sendKeys(pane: string, key: string): Promise<void>;
}

export const PANE_BLOCKED = "pane が確認のダイアログで待っているので打ち込みませんでした。pane か Inbox で先に答えてください";

export function createHerdr(env: Env, bin = "herdr"): Herdr {
  // Some herdr commands (e.g. "pane run") print nothing on success.
  const call = async (args: string[]) => {
    const out = (await run(bin, args, env)).trim();
    return (out ? JSON.parse(out) : { result: {} }) as { result: Record<string, any> };
  };
  const launchArgs = ({ cwd, label, env: vars }: Launch) => [
    "--cwd", cwd,
    "--label", label,
    "--no-focus",
    ...Object.entries(vars).flatMap(([k, v]) => ["--env", `${k}=${v}`]),
  ];
  const place = (result: Record<string, any>): HerdrPlace => ({
    workspace: result.tab.workspace_id,
    tab: result.tab.tab_id,
    pane: result.root_pane.pane_id,
  });
  const herdr: Herdr = {
    async getPane(pane) {
      try {
        const { result } = await call(["pane", "get", pane]);
        return { pane: result.pane.pane_id, agent: result.pane.agent ?? null, status: result.pane.agent_status };
      } catch (err) {
        if (err instanceof CommandError && err.stderr.includes("pane_not_found")) return null;
        throw err;
      }
    },
    async paneProcesses(pane) {
      const { result } = await call(["pane", "process-info", "--pane", pane]);
      return (result.process_info.foreground_processes as Array<{ argv?: string[] }>).map((p) => p.argv ?? []);
    },
    async readPane(pane, lines) {
      // Unlike the other commands, `pane read` prints the terminal text itself, not JSON.
      return run(bin, ["pane", "read", pane, "--source", "recent", "--lines", String(lines)], env);
    },
    async tabLabel(tab) {
      try {
        const { result } = await call(["tab", "get", tab]);
        return (result.tab?.label as string | undefined) ?? null;
      } catch {
        return null;
      }
    },
    async listWorkspaces() {
      const { result } = await call(["workspace", "list"]);
      return (result.workspaces as Array<{ workspace_id: string; label: string }>).map((w) => ({ workspace: w.workspace_id, label: w.label }));
    },
    async createWorkspace(opts) {
      const { result } = await call(["workspace", "create", ...launchArgs(opts)]);
      return place(result);
    },
    async createTab({ workspace, ...opts }) {
      const { result } = await call(["tab", "create", "--workspace", workspace, ...launchArgs(opts)]);
      return place(result);
    },
    async renameTab(tab, label) {
      await call(["tab", "rename", tab, label]);
    },
    async splitPane(pane, { direction, ratio, cwd }) {
      const { result } = await call(["pane", "split", pane, "--direction", direction, "--ratio", String(ratio), "--cwd", cwd, "--no-focus"]);
      return result.pane.pane_id as string;
    },
    async closeTab(tab) {
      await call(["tab", "close", tab]);
    },
    async runInPane(pane, command) {
      await call(["pane", "run", pane, command]);
    },
    async prompt(pane, text) {
      // A pane whose state cannot be read is not typed into either: this throws.
      const now = await herdr.getPane(pane);
      if (now?.status === "blocked") throw new Error(PANE_BLOCKED);
      await call(["agent", "prompt", pane, text]);
    },
    async sendKeys(pane, key) {
      await call(["agent", "send-keys", pane, key]);
    },
  };
  return herdr;
}
