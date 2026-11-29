import { createHash } from "node:crypto";
import type { Ask, Task } from "./types.ts";

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** sha256 hex of the content. Strings hash as-is; other values as key-sorted JSON. */
export function contentHash(content: unknown): string {
  const text = typeof content === "string" ? content : JSON.stringify(stable(content));
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Hash of what a person is shown when asked to decide on a task (`ask`: the open ask shown, else null).
 * Pass it to `act` as `expectedHash` so that the action happens only on what was seen.
 */
export function shownHash(task: Task, ask: Ask | null): string {
  const { title, output, definition, attachments } = task;
  // approving the output also lets the proposed effects run
  const effects = task.effects.filter((e) => e.status === "proposed").map(({ kind, target, payload }) => ({ kind, target, payload }));
  return contentHash({ state: task.state.name, title, output, definition, attachments, effects, ask: ask && { id: ask.id, kind: ask.kind, payload: ask.payload } });
}
