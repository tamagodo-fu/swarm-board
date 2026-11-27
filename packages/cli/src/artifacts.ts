// Files an agent attaches to its output (screenshots, HTML reports). They are copied into
// <stateDir>/artifacts/<task id>/, the one folder the server serves them from; the output lists them.
import { copyFileSync, existsSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { SwarmBoardError } from "@swarm-board/core";

export type OutputArtifact = { file: string; title: string } | { url: string; title: string };

export const defaultStateDir = (env: Record<string, string | undefined>) => env.SWARM_BOARD_STATE_DIR || join(homedir(), ".local/state/swarm-board");

/** What the screen can show: images, HTML (sandboxed), Markdown and text, PDF, JSON. */
const KINDS = /\.(png|jpe?g|gif|webp|svg|html?|md|txt|pdf|json)$/i;
const MAX_BYTES = 20 * 1024 * 1024;

/** Checks every reference first (nothing is copied if one is refused), then copies the files. */
export function saveArtifacts(stateDir: string, taskId: string, prefix: string, refs: readonly string[]): OutputArtifact[] {
  for (const r of refs) {
    if (/^https?:\/\//.test(r)) continue;
    if (!existsSync(r) || !lstatSync(r).isFile()) throw new SwarmBoardError("validation", `--artifact ${r}: no such file (links are not followed)`);
    if (!KINDS.test(r)) throw new SwarmBoardError("validation", `--artifact ${r}: only images, HTML, Markdown, text, PDF or JSON`);
    if (statSync(r).size > MAX_BYTES) throw new SwarmBoardError("validation", `--artifact ${r}: larger than 20 MB`);
  }
  const dir = join(stateDir, "artifacts", taskId);
  return refs.map((r) => {
    if (/^https?:\/\//.test(r)) return { url: r, title: r };
    mkdirSync(dir, { recursive: true });
    // the run prefix keeps an earlier submission's file when a later one has the same name
    const file = `${prefix}-${basename(r).replace(/[^\w.\-]/g, "_")}`;
    copyFileSync(r, join(dir, file));
    return { file, title: basename(r) };
  });
}
