// The tasks a reply of the Chief of Staff talks about. The Inbox puts the decision card of each one that waits on the
// human under the reply, so these are the ones it acted on, passed the message to, or names among what waits.
import type { Act } from "./chief-of-staff-claims.ts";

const named = (text: string, identifier: string) => new RegExp(`(?<![A-Za-z0-9-])${identifier}(?![0-9])`).test(text);

export function replyRefs(say: string, acts: Act[], routedTo: string | null, waiting: string[]): string[] {
  const mentioned = waiting
    .filter((id) => named(say, id))
    .sort((a, b) => say.search(a) - say.search(b));
  // The routed task stays first: without a decision log, the first ref is read as where the message went.
  return [...new Set([...(routedTo ? [routedTo] : []), ...acts.map((a) => a.task), ...mentioned])];
}
