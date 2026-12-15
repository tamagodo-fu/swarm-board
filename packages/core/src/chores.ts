// A chore: a small recurring errand triage labels `chore:<kind>` (e.g. a share request). The agent runs it to the end
// without the person's approval of a definition, and closes it itself when it was done already or is done now.
import type { Task } from "./types.ts";

const PREFIX = "chore:";
/** Only triage's own label makes a chore that may skip the review: an agent or an intake may write any label. */
export const CHORE_LABELER = { kind: "system", name: "triage" } as const;

export const choreLabel = (kind: string) => `${PREFIX}${kind}`;
export const isChore = (task: Pick<Task, "labels">) => task.labels.some((l) => l.startsWith(PREFIX));
