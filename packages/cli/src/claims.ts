// What the agent says it made (a commit, a file), checked before the output goes in for review.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { SwarmBoardError } from "@swarm-board/core";

export type SubmitClaim = { kind: "commit"; repo: string; ref: string } | { kind: "file"; path: string };
export type CheckedClaim = { kind: "commit"; repo: string; ref: string; hash: string; subject: string } | { kind: "file"; path: string };

/** Checks every claim; throws `validation` naming each one that does not hold, so nothing is submitted. */
export function checkClaims(claims: readonly SubmitClaim[]): CheckedClaim[] {
  const checked: CheckedClaim[] = [];
  const failed: string[] = [];
  for (const c of claims) {
    const result = c.kind === "commit" ? checkCommit(c) : checkFile(c);
    if (typeof result === "string") failed.push(result);
    else checked.push(result);
  }
  if (failed.length) throw new SwarmBoardError("validation", `claims that do not hold:\n${failed.map((f) => `- ${f}`).join("\n")}`);
  return checked;
}

function checkCommit(c: { repo: string; ref: string }): CheckedClaim | string {
  const what = `commit ${c.ref} in ${c.repo}`;
  if (!isAbsolute(c.repo)) return `${what}: repo must be an absolute path`;
  if (!c.ref || c.ref.startsWith("-")) return `${what}: not a ref`;
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", c.repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim();
    const hash = git("rev-parse", "--verify", "--quiet", "--end-of-options", `${c.ref}^{commit}`);
    const subject = git("log", "-1", "--format=%s", hash);
    return { kind: "commit", repo: c.repo, ref: c.ref, hash, subject };
  } catch {
    return `${what}: no such commit`;
  }
}

function checkFile(c: { path: string }): CheckedClaim | string {
  if (!isAbsolute(c.path)) return `${c.path}: must be an absolute path`;
  if (!existsSync(c.path) || !lstatSync(c.path).isFile()) return `${c.path}: no such file`;
  return { kind: "file", path: c.path };
}

export function claimLines(claims: readonly CheckedClaim[] | undefined): string {
  return (claims ?? [])
    .map((c) => (c.kind === "commit" ? `- 確認済み: commit ${c.hash.slice(0, 7)} ${c.subject}` : `- 確認済み: ${c.path}`))
    .join("\n");
}
