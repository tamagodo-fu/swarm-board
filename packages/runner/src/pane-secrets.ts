// A database URL holds a password, and `ps` shows every argument: it must not go to `herdr tab create --env`
// or `codex -c`. Instead the pane reads it from a file only the person can read, then deletes the file, so it is
// in the environment of the pane's shell and of what the shell starts (Codex hands that on to its own commands:
// its shell_environment_policy inherits everything unless the person narrowed it).
import { rmSync, writeFileSync } from "node:fs";
import { shq } from "./exec.ts";

const isSecret = (name: string, value: string) => name === "SWARM_BOARD_DATABASE_URL" || /^postgres(ql)?:\/\//.test(value);

/** The variables that may be arguments (`open`), and those that must not (`secret`). */
export function splitSecrets(vars: Record<string, string>): { open: Record<string, string>; secret: Record<string, string> } {
  const entries = Object.entries(vars);
  return {
    open: Object.fromEntries(entries.filter(([k, v]) => !isSecret(k, v))),
    secret: Object.fromEntries(entries.filter(([k, v]) => isSecret(k, v))),
  };
}

/** What to type into the pane to run `script` with `secret` in the environment. `file` holds them until the pane reads it. */
export function paneCommand(script: string, secret: Record<string, string>, file: string): string {
  const run = `sh '${script}'`;
  const lines = Object.entries(secret).map(([k, v]) => `export ${k}=${shq(v)}`);
  if (!lines.length) return run;
  rmSync(file, { force: true });
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
  return `. '${file}' && rm -f '${file}' && ${run}`;
}
