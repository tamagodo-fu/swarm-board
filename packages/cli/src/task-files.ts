// Files the person hands over (a spreadsheet, a deck, a screenshot): on a task, for its agent to work from, kept in
// <stateDir>/files/<task id>/, apart from the task's attachments (those are the sources a task was filed from,
// and triage reads them as such); or with a line to the Chief of Staff, kept in
// <stateDir>-chat-files/<org id>/<message id>/ (outside the state folder, where the Chief of Staff works, so that it can
// be let into its own org's folder only). Each folder's index.json keeps each file's name as it was given.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { SwarmBoardError } from "@swarm-board/core";

export const TASK_FILE_MAX_BYTES = 50 * 1024 * 1024;

export interface TaskFile {
  /** The name it is kept under, in the task's folder. */
  name: string;
  /** The name it was given. */
  title: string;
  size: number;
  addedAt: string;
}

const INDEX = "index.json";
/** A kept name: written by addTaskFile only (never the index, never a path). */
const KEPT = /^[0-9a-z]+-[\w.\-]+$/;

export const taskFilesDir = (stateDir: string, taskId: string) => join(stateDir, "files", taskId);

function readIndex(dir: string): Record<string, { title: string; addedAt: string }> {
  try {
    return JSON.parse(readFileSync(join(dir, INDEX), "utf8")) as Record<string, { title: string; addedAt: string }>;
  } catch {
    return {};
  }
}

/** A folder's files, oldest first, each with its path on disk. */
function listIn(dir: string): Array<TaskFile & { path: string }> {
  const index = readIndex(dir);
  return Object.entries(index)
    .filter(([name]) => KEPT.test(name) && existsSync(join(dir, name)))
    .map(([name, v]) => ({ name, title: v.title, addedAt: v.addedAt, size: statSync(join(dir, name)).size, path: join(dir, name) }))
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.name.localeCompare(b.name));
}

/** The name as given, without folders or control characters, and not too long. */
function cleanTitle(given: string): string {
  const base = given.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  if (!clean || clean === "." || clean === "..") throw new SwarmBoardError("validation", "the file needs a name");
  return clean;
}

/** Keeps a file in the folder. Its kept name is made here: ASCII only, unique, with the given name's extension. */
function addIn(dir: string, given: string, body: Uint8Array, now: Date): TaskFile {
  const title = cleanTitle(given);
  if (!body.length) throw new SwarmBoardError("validation", `${title}: the file is empty`);
  if (body.length > TASK_FILE_MAX_BYTES) throw new SwarmBoardError("validation", `${title}: larger than 50 MB`);
  const ascii = title.replace(/[^\w.\-]/g, "_").replace(/^[._]+/, "");
  const ext = extname(title).replace(/[^\w.]/g, "").slice(0, 12);
  const stem = /[a-z0-9]/i.test(ascii.replace(/\.[^.]*$/, "")) ? ascii.slice(0, 80) : `file${ext}`;
  const name = `${now.getTime().toString(36)}${randomBytes(3).toString("hex")}-${stem}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), body);
  const index = readIndex(dir);
  index[name] = { title, addedAt: now.toISOString() };
  writeFileSync(join(dir, INDEX), JSON.stringify(index, null, 2));
  return { name, title, size: body.length, addedAt: now.toISOString() };
}

/** One of the folder's files, or null: only a kept name directly in it (no links out of it). */
function readIn(dir: string, name: string): { body: Buffer; file: TaskFile } | null {
  if (!KEPT.test(name)) return null;
  const entry = readIndex(dir)[name];
  if (!entry) return null;
  try {
    const folder = realpathSync(dir);
    const path = realpathSync(join(folder, name));
    if (!path.startsWith(folder + sep) || !statSync(path).isFile()) return null;
    const body = readFileSync(path);
    return { body, file: { name, title: entry.title, addedAt: entry.addedAt, size: body.length } };
  } catch {
    return null;
  }
}

export const listTaskFiles = (stateDir: string, taskId: string) => listIn(taskFilesDir(stateDir, taskId));
export const addTaskFile = (stateDir: string, taskId: string, given: string, body: Uint8Array, now = new Date()) =>
  addIn(taskFilesDir(stateDir, taskId), given, body, now);
export const readTaskFile = (stateDir: string, taskId: string, name: string) => readIn(taskFilesDir(stateDir, taskId), name);

/** Removes one of the task's files. False when there was no such file. */
export function removeTaskFile(stateDir: string, taskId: string, name: string): boolean {
  if (!KEPT.test(name)) return false;
  const dir = taskFilesDir(stateDir, taskId);
  const index = readIndex(dir);
  if (!index[name]) return false;
  delete index[name];
  rmSync(join(dir, name), { force: true });
  writeFileSync(join(dir, INDEX), JSON.stringify(index, null, 2));
  return true;
}

// ---- files handed to the Chief of Staff with a line of the conversation ----

/** A message id as the screen makes it: nothing else names a folder. */
export const MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const chatFilesDir = (stateDir: string) => `${resolve(stateDir)}-chat-files`;
export const chatOrgDir = (stateDir: string, orgId: string) => join(chatFilesDir(stateDir), orgId);

/** Moves what was first kept in <stateDir>/chat-files/ to where it is kept now. The server and the runner call it as
 * they start, maybe at once. A message that already has files in the new place stays where it was. */
export function moveChatFiles(stateDir: string): void {
  /** Another process may have taken it, or the folder is not empty: both leave nothing to do here. */
  const attempt = (act: () => void) => {
    try {
      act();
    } catch (err) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
    }
  };
  const folders = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []);
  const first = join(resolve(stateDir), "chat-files");
  for (const org of folders(first)) {
    for (const message of folders(join(first, org))) {
      mkdirSync(chatOrgDir(stateDir, org), { recursive: true });
      attempt(() => renameSync(join(first, org, message), join(chatOrgDir(stateDir, org), message)));
    }
    attempt(() => rmdirSync(join(first, org)));
  }
  attempt(() => rmdirSync(first));
}

export function addChatFile(stateDir: string, orgId: string, messageId: string, given: string, body: Uint8Array, now = new Date()): TaskFile {
  if (!MESSAGE_ID.test(messageId)) throw new SwarmBoardError("validation", "not a message id");
  return addIn(join(chatOrgDir(stateDir, orgId), messageId), given, body, now);
}
export const listChatFiles = (stateDir: string, orgId: string, messageId: string) =>
  MESSAGE_ID.test(messageId) ? listIn(join(chatOrgDir(stateDir, orgId), messageId)) : [];
export const readChatFile = (stateDir: string, orgId: string, messageId: string, name: string) =>
  MESSAGE_ID.test(messageId) ? readIn(join(chatOrgDir(stateDir, orgId), messageId), name) : null;

/** The chat file at `path` (as the Chief of Staff was given it), or null for any path that is not one of this org's. */
export function chatFileAt(stateDir: string, orgId: string, path: string): { body: Buffer; file: TaskFile } | null {
  const [messageId, name, ...rest] = relative(chatOrgDir(stateDir, orgId), resolve(path)).split(sep);
  return messageId && name && !rest.length ? readChatFile(stateDir, orgId, messageId, name) : null;
}
