// The credential of one run for the server's agent port. Only its hash is kept, under <stateDir>/agent-tokens/,
// which a confined pane cannot read.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface AgentGrant {
  taskId: string;
  runId: string;
  agent: string;
}

const fileOf = (stateDir: string, token: string) => join(stateDir, "agent-tokens", `${createHash("sha256").update(token).digest("hex")}.json`);

/** Writes (or rewrites, after the run took its task again) what `token` stands for. */
export function writeAgentGrant(stateDir: string, token: string, grant: AgentGrant): void {
  mkdirSync(join(stateDir, "agent-tokens"), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(stateDir, token), JSON.stringify(grant), { mode: 0o600 });
}

export function issueAgentToken(stateDir: string, grant: AgentGrant): string {
  const token = randomBytes(32).toString("hex");
  writeAgentGrant(stateDir, token, grant);
  return token;
}

export function readAgentGrant(stateDir: string, token: string): AgentGrant | null {
  if (!token) return null;
  try {
    return JSON.parse(readFileSync(fileOf(stateDir, token), "utf8")) as AgentGrant;
  } catch {
    return null;
  }
}
