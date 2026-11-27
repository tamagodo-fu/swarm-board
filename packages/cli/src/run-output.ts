// An agent's final output, kept on the task as the agent's comment so the next agent can take over.
// The first line names the run; the runner uses it to record each run only once.

export type RunEnd = "submitted" | "ended" | "stopped" | "expired";

const END_LABEL: Record<RunEnd, string> = { submitted: "提出", ended: "終了", stopped: "停止", expired: "期限切れ" };

const HEAD = /^最終出力\(([^)]+)\) · run ([0-9a-f]{8})$/;

export const shortRun = (runId: string) => runId.slice(0, 8);

export function runOutputComment(runId: string, end: RunEnd, text: string): string {
  return `最終出力(${END_LABEL[end]}) · run ${shortRun(runId)}\n\n${text.trim()}`;
}

/** The run (8 hex chars) a comment is the final output of, or null. */
export function runOfComment(body: string): string | null {
  return HEAD.exec(body.split("\n", 1)[0] ?? "")?.[2] ?? null;
}
