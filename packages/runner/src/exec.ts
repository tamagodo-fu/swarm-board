import { execFile } from "node:child_process";

export type Env = Record<string, string | undefined>;

export class CommandError extends Error {
  readonly bin: string;
  readonly code: number | null;
  readonly stderr: string;
  readonly stdout: string;
  constructor(bin: string, code: number | null, stderr: string, stdout = "") {
    super(`${bin} exited ${code}: ${stderr.trim().slice(0, 500)}`);
    this.bin = bin;
    this.code = code;
    this.stderr = stderr;
    this.stdout = stdout;
  }
}

/** Runs `bin` (looked up on env.PATH) and resolves its stdout. */
export function run(bin: string, args: string[], env: Env, opts: { cwd?: string; timeoutMs?: number; input?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      { env, cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof err.code === "number" ? err.code : null;
          reject(new CommandError(bin, code, stderr || err.message, stdout));
        } else resolve(stdout);
      },
    );
    if (opts.input !== undefined && child.stdin) {
      // If the program exits before consuming stdin, report its process error via execFile.
      child.stdin.on("error", (err) => {
        if (!("code" in err) || err.code !== "EPIPE") reject(err);
      });
      child.stdin.end(opts.input);
    }
  });
}

/** POSIX single-quote for a shell command line. */
export function shq(s: string): string {
  return /^[A-Za-z0-9_\-.,/:=@%+]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
