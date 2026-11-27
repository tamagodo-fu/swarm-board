import { fail } from "../errors.ts";
import type { Attachment, Definition } from "../types.ts";

/** Todo means "definition approved": it needs a definition and at least one source attachment. A Goal is optional (chores have none). */
export function checkReadyForTodo(t: { definition: Definition | null; goal: string | null; attachments: Attachment[] }): void {
  if (!t.definition) fail("missing_definition", "define the output (definition) before approving");
  if (t.attachments.length === 0) fail("missing_attachment", "attach the source (URL of the original message/minutes) before approving");
}
