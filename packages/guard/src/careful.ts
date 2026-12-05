// Calls a Claude Code pane never runs on its own, even though everything else needs no permission dialog:
// the person is asked. (Final steps in their name are in autonomy.ts; this is what hard to undo on the machine.)
import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { isOutsideWrite } from "./outside-write.ts";
import { commands, OPAQUE, unquote } from "./shell-write.ts";

const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "run_terminal_command"]);
const FILE_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);
const INTERPRETERS = /^(sh|bash|zsh|dash|fish|node|python[\d.]*|perl|ruby|deno|bun|php|osascript)$/;
const DOCKER_DROP = new Set(["prune", "rm", "rmi"]);
const DESTRUCTIVE_WORD = /\b(rm|rmdir|docker|gcloud|mise|reset|clean|find|unlink|shred)\b|--force|git\s+push/;

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** Deleting (rm, rmdir) outside the working folder and the temp folders. */
function deletesOutside(args: string[], cwd: string): boolean {
  const roots = [cwd, tmpdir(), "/tmp", "/private/tmp"];
  return args.filter((a) => !a.startsWith("-")).some((a) => {
    // The shell decides what these become, so they count as outside.
    if (/[$`*?[{]|^~[^/]/.test(a)) return true;
    const p = resolve(cwd, a.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
    return !roots.some((r) => inside(r, p));
  });
}

function carefulCommand([cmd, ...args]: string[], cwd: string): boolean {
  if (cmd === undefined) return false;
  // Global options (git -C dir, docker -H host) come before the verb, so a verb is looked for anywhere.
  const has = (...w: string[]) => w.every((x) => args.includes(x));
  if (cmd === "git") {
    return (
      (args.includes("push") && args.some((a) => a === "-f" || a.startsWith("--force") || a.startsWith("+"))) ||
      (has("reset", "--hard")) ||
      args.includes("clean")
    );
  }
  if (cmd === "docker") return args.some((a) => DOCKER_DROP.has(a));
  if (cmd === "gcloud") return args.includes("billing") || has("services", "disable");
  if (cmd === "mise") return args.includes("uninstall");
  if (cmd === "find") return args.includes("-delete") || args.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a));
  if (cmd === "rm" || cmd === "rmdir") return deletesOutside(args, cwd);
  return false;
}

/** Whether the call is one the person must allow. */
export function careful(toolName: string | undefined, input: Record<string, unknown> | undefined, cwd: string | undefined): boolean {
  if (!toolName) return false;
  if (!cwd) return true;
  if (FILE_TOOLS.has(toolName)) {
    const f = input?.file_path ?? input?.notebook_path;
    return typeof f !== "string" || deletesOutside([f], cwd);
  }
  if (toolName.startsWith("mcp__")) return isOutsideWrite(toolName, input);
  if (!SHELL_TOOLS.has(toolName)) return false;
  const c = input?.command;
  const line = Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "";
  // A line that hides what it runs (sh -c, eval…) and names a destructive tool is read as destructive.
  const plain = unquote(line);
  const opaque = OPAQUE.test(line) || OPAQUE.test(plain) || commands(line).some(([c]) => INTERPRETERS.test(c ?? ""));
  if (opaque && DESTRUCTIVE_WORD.test(plain)) return true;
  return commands(line).some((argv) => carefulCommand(argv, cwd));
}
