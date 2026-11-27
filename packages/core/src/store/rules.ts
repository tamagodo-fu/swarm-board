import { fail } from "../errors.ts";
import type { Definition } from "../types.ts";

/** For an agent or the system, Todo means "definition approved": it needs a definition. The human is not asked for one. */
export function checkReadyForTodo(t: { definition: Definition | null }): void {
  if (!t.definition) fail("missing_definition", "define the output (definition) before approving");
}
