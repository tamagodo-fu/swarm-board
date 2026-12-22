// Words in an output are not a Slack draft. The guard records each draft it saw saved (`recordSlackDraft`), and a
// submission that hands in a Slack reply or draft needs one, or the agent's word that there is none. Either way the
// output then carries a line right under its first one that says which, so no reader has to guess from the agent's own wording.
import { fail } from "./errors.ts";
import type { Output, SlackDraft, SubmitInput, Task } from "./types.ts";

/**
 * How an `sb submit --send` names one Slack message: the person approves these words, and only they go out.
 * `connect`: the channel is shared with other companies, and the person is told so in what they approve.
 */
export const slackSendText = (m: { channel: string; threadTs: string | null; text: string }, connect = false) =>
  `Slack channel_id=${m.channel}${m.threadTs ? ` thread_ts=${m.threadTs}` : ""}${connect ? " (Slack Connect: 社外の人がいる)" : ""}\n\n${m.text}`;

/** A draft the guard saw saved. */
export interface SavedDraft {
  channel: string;
  threadTs: string | null;
  text: string;
  at: string;
}

const STAMP = "Slack の下書き欄: ";
/** Slack by name, or a message in a thread or DM: the words alone also mean other things (threads of a program). */
const SLACK_PLACE = /slack|(?:スレッド|\bDM\b)\s*(?:への|の|で|に)?\s*(?:返信|返事|投稿|下書き)/i;
const DRAFT_WORD = /下書き|\bdraft(?!\s*(?:PR|pull))/i;
/** A task that asks for a Slack reply or draft: the two words near each other in one sentence. */
const ASKS = /(?:slack|(?<!マルチ)スレッド|\bDM\b)[^\n。]{0,40}(?:返信|返事|下書き|draft(?!\s*PR)|reply)|(?:返信|返事|下書き|reply)[^\n。]{0,20}(?:slack|(?<!マルチ)スレッド)/i;

/** A send the guard would let out (it compares `send` itself, whatever kind it is called), or one called Slack. */
const slackSend = (output: Output | null) => {
  const send = output?.send?.trim();
  return send && (send.startsWith("Slack channel_id=") || output!.sendKind?.startsWith("slack-")) ? send : undefined;
};

const taskText = (t: Task) => [t.title, t.description, t.definition?.outcome, ...(t.definition?.acceptance ?? []), t.definition?.deliverableForm].join("\n");

/** Whether what is handed in is a Slack reply or draft: by its send, its own words, or what the task asks for. */
function handsInSlack(task: Task, output: Output | null): boolean {
  if (slackSend(output)) return true;
  const said = `${output?.to ?? ""}\n${output?.body ?? ""}`;
  // A thread or a DM is Slack's only when Slack is named somewhere: a review or a mail has threads too.
  const named = [said, taskText(task), ...task.attachments.flatMap((a) => [a.url, a.title])].join("\n");
  if (!/slack/i.test(named)) return false;
  return (DRAFT_WORD.test(said) && SLACK_PLACE.test(`${said}\n${taskText(task)}`)) || ASKS.test(taskText(task));
}

/** The newest saved draft that is this output: for a send, the same words to the same place. */
function draftOf(output: Output | null, drafts: readonly SavedDraft[]): SavedDraft | undefined {
  const send = slackSend(output)?.replace(" (Slack Connect: 社外の人がいる)", "");
  return drafts.findLast((d) => !send || slackSendText(d).trim() === send);
}

/** Without any line about the draft box: only the ledger's own may stay. */
const unstamped = (body: string) =>
  body.split(/\r?\n/).filter((l) => !l.replace(/^[\s>*#_-]+/, "").startsWith(STAMP.trim())).join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");

/** Under the first line: the screen shows that one large, as the conclusion. */
function stamped(body: string, line: string): string {
  const [first = "", ...rest] = body.split("\n");
  const after = rest.join("\n").replace(/^\n+/, "");
  return [first, line, ...(after ? [after] : [])].join("\n\n");
}

function stampLine(d: SlackDraft): string {
  if (d.state === "none") return `${STAMP}入っていない。下にあるのは文面だけ(理由: ${d.reason.replace(/\s+/g, " ")})`;
  const where = `channel=${d.channel}${d.threadTs ? ` thread_ts=${d.threadTs}` : ""}`;
  return `${STAMP}入れた記録あり(${where}、${d.at.slice(0, 16)}Z、書き出し「${d.opening}」)。今も残っているかは見ていない`;
}

/**
 * The output as it is kept: the agent's own `slackDraft` is dropped, and one is set from the saved drafts or from
 * `noSlackDraft`. Refused when a Slack reply or draft is handed in with neither.
 */
export function checkSlackDraft(task: Task, input: SubmitInput, drafts: readonly SavedDraft[]): Output | null | undefined {
  const given = input.output === undefined ? task.output : input.output;
  const { slackDraft: claimed, ...rest } = given ?? { body: "" };
  const output: Output | null = given ? { ...rest, body: rest.body.includes(STAMP.trim()) ? unstamped(rest.body) : rest.body } : null;
  // Sent: the draft is behind it.
  if (input.sent) return output;
  if (!handsInSlack(task, output)) return input.output === undefined ? undefined : output;
  const saved = draftOf(output, drafts);
  const reason = input.noSlackDraft?.trim();
  if (!saved && input.done) fail("invalid_transition", `${task.identifier} hands in a Slack reply or draft that is not in Slack: submit it for the person's review`);
  // Nothing new is handed in: what was stamped stays (rewriting it would undo the person's approval).
  if (input.output === undefined && claimed) return undefined;
  if (!saved && !reason) {
    fail(
      "validation",
      `${task.identifier} hands in a Slack reply or draft, and no draft of it was saved in Slack: words in the output are not a draft. Save it with slack_send_message_draft (the same channel_id, thread_ts and words as --send) and submit again. Only when it cannot be saved, or no Slack draft is meant, add --no-slack-draft "<why>": the output then says it is not in Slack.`,
    );
  }
  if (input.output === undefined || !output) return undefined;
  const slackDraft: SlackDraft = saved
    ? { state: "saved", channel: saved.channel, threadTs: saved.threadTs, at: saved.at, opening: saved.text.replace(/\s+/g, " ").slice(0, 30) }
    : { state: "none", reason: reason! };
  return { ...output, body: stamped(output.body, stampLine(slackDraft)), slackDraft };
}
