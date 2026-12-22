// A dialog in an agent's pane that the board does not know (no hook sees it: folder trust, MCP server approval, a
// sign-in) becomes a question in the Inbox. The person's choice there is typed into the pane by the runner.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentHash, type Ask, type Run, type Store, type Task } from "@swarm-board/core";
import type { Herdr, PaneInfo } from "./herdr.ts";

/** Lines of the pane read for the dialog, and the most of them a card shows. */
const SCREEN_LINES = 200;
const DIALOG_LINES = 80;
const RULE = /^\s*─{10,}/;
const FOOTER = /\b(enter|esc) to (confirm|select|continue|cancel|submit)\b/i;
const MARKED = /^(\s*[❯›]\s+)\S/;
const CHECKBOX = /^\[[ x✔✓]?\]/i;
/**
 * What may be a secret or a sign-in. A screen that shows any of it is not copied at all: masking the value misses
 * the forms nobody thought of, and a choice must not be made on a screen shown in part.
 */
const SECRETS = [
  /(token|secret|pass|key|credential)\w*["']?\s*[=:]\s*\S/i,
  /passw(or)?d|パスワード|\b(sign|log)[ -]?in\b|one-time|\s-u\s+\S+:/i,
  /:\/\/\S*[?#]/,
  /--?(token|password|secret|key)\s+\S/i,
  /\bbearer\s+\S/i,
  /[?&][\w.-]+=/,
  /:\/\/[^\s/]*@/,
  /oauth|authoriz|\/login\b|\/device\b|hooks\.slack\.com/i,
  /\b(sk-|gh[pousr]_|github_[p]at_|glpat-|npm_|xox[abposr]-|AKIA|AIza)[\w-]{6,}/,
  /\beyJ[\w-]{8,}\./,
  /\b(?=[A-Za-z0-9+=_]*\d)(?=[A-Za-z0-9+=_]*[A-Za-z])[A-Za-z0-9+=_]{24,}/,
];

export interface Dialog {
  /** The text above the choices. */
  text: string;
  options: string[];
  /** The index of the choice the cursor is on. */
  at: number;
}

/**
 * The lines of the screen that hold the dialog: from the first line drawn across it, so that one drawn inside the
 * dialog hides nothing. Null when the read is full: the top may be cut off, and no line in it says where it was.
 */
function region(screen: string): string[] | null {
  if (screen.split("\n").length >= SCREEN_LINES) return null;
  const all = screen.trimEnd().split("\n");
  return all.slice(all.findIndex((l) => RULE.test(l)) + 1);
}

/** A list of choices with a cursor and the keys to use under it, with nothing secret on the screen; else null. */
export function parseDialog(screen: string): Dialog | null {
  const lines = region(screen);
  if (!lines || lines.length > DIALOG_LINES || SECRETS.some((s) => s.test(lines.join("\n")))) return null;
  if (!lines.some((l) => FOOTER.test(l))) return null;
  const marked = lines.findLastIndex((l) => MARKED.test(l));
  if (marked < 0) return null;
  const column = MARKED.exec(lines[marked]!)![1]!.length;
  // The list ends at a blank line, the footer, or a line further left (the one that asks).
  const inList = (l: string | undefined) => !!l?.trim() && !FOOTER.test(l) && l.length - l.trimStart().length >= column;
  let from = marked;
  let to = marked;
  while (inList(lines[from - 1])) from--;
  while (inList(lines[to + 1])) to++;

  const options: string[] = [];
  let at = 0;
  for (const [i, line] of lines.slice(from, to + 1).entries()) {
    const indent = line.length - line.trimStart().length;
    if (from + i === marked) at = options.push(line.slice(column).trim()) - 1;
    else if (indent === column) options.push(line.trim());
    else if (indent > column && options.length) options[options.length - 1] += ` ${line.trim()}`;
    else return null;
  }
  if (options.length < 2 || options.some((o) => CHECKBOX.test(o))) return null;
  return { text: lines.slice(0, from).join("\n").trim(), options, at };
}

/** The screen and the choices offered for it, wherever the cursor is now within them; only the hash is kept. */
const signature = (screen: string, dialog: Dialog | null) =>
  contentHash({ lines: (region(screen) ?? [screen]).map((l) => l.replace(/[❯›]/, " ").trimEnd()), dialog: dialog && [dialog.text, dialog.options] });

/** The Inbox card for what the pane shows. A screen that cannot be read is not copied: it can show a sign-in URL. */
function card(identifier: string, dialog: Dialog | null): Record<string, unknown> {
  const head = `${identifier} の agent が pane の確認で止まっています。`;
  if (!dialog) {
    return {
      paneDialog: true,
      question: `${head}画面は載せていません(選択肢の形で読めないか、サインインや秘密らしい値がある画面です)。中で操作する時は herdr の tab「${identifier}」で答えてください。`,
      options: [{ label: "Esc で閉じる", description: "この確認を取り消す" }],
    };
  }
  return {
    paneDialog: true,
    question: `${head}選んだものを runner が pane に打ち込みます(「棄却」は Esc)。\n\n${dialog.text}`,
    options: dialog.options.map((label) => ({ label })),
  };
}

export function createPaneDialogs(store: Store, herdr: Herdr, stateDir: string) {
  const dir = join(stateDir, "pane-dialogs");
  const noteOf = (runId: string) => join(dir, `${runId}.json`);
  const readNote = (runId: string): { askId: string; signature: string } | null => {
    try {
      return JSON.parse(readFileSync(noteOf(runId), "utf8"));
    } catch {
      return null;
    }
  };
  const read = async (pane: string) => {
    const screen = await herdr.readPane(pane, SCREEN_LINES);
    const dialog = parseDialog(screen);
    return { dialog, signature: signature(screen, dialog) };
  };

  async function ask(task: Task, run: Run): Promise<void> {
    const { dialog, signature } = await read(run.herdrPane!);
    const opened = await store.openAsk(task.id, { agent: run.agent, kind: "question", runId: run.id, payload: card(task.identifier, dialog) });
    mkdirSync(dir, { recursive: true });
    writeFileSync(noteOf(run.id), JSON.stringify({ askId: opened.id, signature }));
  }

  /** The keys that give the person's answer to the dialog; null when the answer picks no choice. */
  function keysFor(answered: Ask, dialog: Dialog | null): string[] | null {
    if (answered.status === "rejected") return ["esc"];
    // Only a picked choice is typed, never words.
    const picked = answered.answer?.option;
    if (picked === undefined) return null;
    if (!dialog) return picked === 0 ? ["esc"] : null;
    const move = picked - dialog.at;
    return [...Array<string>(Math.abs(move)).fill(move > 0 ? "down" : "up"), "enter"];
  }

  /** Types an answered card into its pane, and takes back a card whose dialog is gone. */
  async function settle(task: Task, run: Run, pane: PaneInfo): Promise<void> {
    const note = readNote(run.id);
    if (!note) return;
    const held = await store.getAsk(note.askId);
    if (held?.status === "open") {
      if (pane.status === "blocked") return;
      await store.closeAskFromPane(held.id, "canceled");
    }
    // An answer is used once: whatever does not get through is asked again.
    rmSync(noteOf(run.id), { force: true });
    if (pane.status !== "blocked" || (held?.status !== "answered" && held?.status !== "rejected")) return;
    const { dialog, signature } = await read(run.herdrPane!);
    // Another dialog than the one the person read is not answered for them.
    if (signature !== note.signature) return;
    const keys = keysFor(held, dialog);
    if (!keys) {
      await store.comment(task.id, "pane の確認には文を打ち込めないので、何も打ち込んでいません。カードの選択肢を選んでください。", { kind: "system", name: "runner" });
      return;
    }
    for (const key of keys) await herdr.sendKeys(run.herdrPane!, key);
  }

  return { ask, settle };
}
