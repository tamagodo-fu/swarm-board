// Does a shell line write outside the machine? A rough reader, not a shell parser, so it leans to "yes":
// - every command in the line is checked (split on ; && || | & newlines, ( ) { }, `…` and $( ),
// - wrappers (sudo, env, timeout, nice, xargs…) and paths (/usr/bin/git) are seen through,
// - when a network tool appears inside text we cannot read (sh -c, eval, source), the line counts as a write.

const NETWORK_TOOLS = /\b(git|gh|curl|wget|npm|pnpm|yarn|bun|gcloud|vercel|ssh|scp|sftp|rsync|nc|ncat|http|https|aws|gsutil)\b/;
export const OPAQUE =
  /\b(sh|bash|zsh|dash|fish)\s+(-\w*c\b)|\b(node|python[\d.]*|perl|ruby|deno|bun|php|osascript)\s+(-\w*[ec]\b|--eval\b)|\beval\b|\bsource\b|(^|\s)\.\s/;
const WRAPPERS = new Set(["sudo", "doas", "env", "command", "exec", "time", "nohup", "nice", "timeout", "xargs", "stdbuf", "ionice", "caffeinate"]);
const SEPARATORS = /;|&&|\|\||\||&|\n|\(|\)|\{|\}|`|\$\(/;

/** What the shell makes of a word: quotes and backslashes join into it (`g"i"t`, `gi''t`, `g\\it` → git). */
export const unquote = (w: string) => w.replace(/\\(.)/g, "$1").replace(/['"]/g, "");

/** Words of each command, with leading env assignments and wrappers (and their options) removed. */
export function commands(line: string): string[][] {
  return line.split(SEPARATORS).map((seg) => {
    const argv = seg.trim().split(/\s+/).map(unquote).filter(Boolean);
    let i = 0;
    for (;;) {
      const w = argv[i];
      if (w === undefined) break;
      const base = w.split("/").pop()!;
      // `$RUN gh …`: the variable is most likely a wrapper; look at what follows.
      if (/^\w+=/.test(w) || WRAPPERS.has(base) || w.startsWith("$")) i++;
      else if (i > 0 && WRAPPERS.has(argv[i - 1]!.split("/").pop()!) && /^(-|\d)/.test(w)) i++; // wrapper options
      else if (i > 0 && /^-/.test(argv[i - 1]!) && /^(\d|\{\})/.test(w)) i++; // values of wrapper options
      else break;
    }
    const rest = argv.slice(i);
    if (rest[0]) rest[0] = rest[0].split("/").pop()!;
    return rest;
  });
}

/** `-X POST`, `-XPOST`, `-sXPOST`, `--request POST`, `--request=POST`, `--method=…`. */
function methodOf(args: string[], long: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const eq = long.map((l) => `${l}=`).find((p) => a.startsWith(p));
    if (eq) return a.slice(eq.length).toUpperCase();
    if (long.includes(a)) return (args[i + 1] ?? "").toUpperCase();
    const short = /^-([A-Za-z]*)X(.*)$/.exec(a);
    if (short && !a.startsWith("--")) return (short[2] || args[i + 1] || "").toUpperCase();
  }
  return null;
}

/** A short-flag cluster (`-sd`, `-dkey=v`, `-ftitle=x`) or long flag that carries a body. */
function hasFlag(args: string[], shortChars: string, long: RegExp): boolean {
  return args.some((a) => (a.startsWith("--") ? long.test(a) : /^-[A-Za-z]/.test(a) && [...shortChars].some((c) => clusterHas(a, c))));
}

/** Whether `c` is one of the flags in the cluster, before any attached value starts. */
function clusterHas(cluster: string, c: string): boolean {
  for (const ch of cluster.slice(1)) {
    if (ch === c) return true;
    if (!/[A-Za-z]/.test(ch)) return false;
  }
  return false;
}

export function curlWrites(args: string[]): boolean {
  const method = methodOf(args, ["--request"]);
  if (method && method !== "GET" && method !== "HEAD") return true;
  // -K / --config: the config file can carry a method and a body we cannot see.
  return hasFlag(args, "dFTK", /^--(data|form|upload-file|json|config)/);
}

const GH_READ = /^(view|list|status|diff|checks|search|browse)$/;

function ghWrites(args: string[]): boolean {
  if (args[0] === "api") {
    const method = methodOf(args, ["--method"]);
    if (method) return method !== "GET";
    return hasFlag(args, "fF", /^--(field|raw-field|input)/);
  }
  if (args[0] === "auth" || args[0] === "help" || args[0] === "--version") return false;
  const sub = args[0] === "search" ? "search" : args[1];
  return !(sub && GH_READ.test(sub));
}

const COMMAND_WRITES: Array<(cmd: string, args: string[]) => boolean> = [
  (cmd, args) => cmd === "git" && args.includes("push"),
  (cmd, args) => cmd === "gh" && ghWrites(args),
  (cmd, args) => cmd === "curl" && curlWrites(args),
  (cmd, args) => cmd === "wget" && args.some((a) => /^--(post|method|body)/.test(a)),
  (cmd, args) => ["npm", "pnpm", "yarn", "bun"].includes(cmd) && args[0] === "publish",
  (cmd, args) => cmd === "gcloud" && args.some((a) => /^(deploy|create|delete|update|set)$/.test(a)),
  (cmd, args) => cmd === "vercel" && args.some((a) => a === "deploy" || a === "--prod"),
  (cmd) => ["ssh", "scp", "sftp", "rsync", "nc", "ncat"].includes(cmd),
];

/** Whole-text backstop for what the splitter might miss. */
const BACKSTOP = [/\bgit\b[^\n;&|]*\bpush\b/, /\b(npm|pnpm|yarn|bun)\s+publish\b/];

export function shellWrites(line: string): boolean {
  if (OPAQUE.test(line) && NETWORK_TOOLS.test(unquote(line))) return true;
  if (BACKSTOP.some((re) => re.test(unquote(line)))) return true;
  return commands(line).some(([cmd, ...args]) => cmd !== undefined && COMMAND_WRITES.some((w) => w(cmd, args)));
}
