// What you can do to a task that waits on you: answer / go with a comment, reject, done, archive, later.
// Shared by the Inbox's current item and the board's peek.
import { FIXED_DEFINITION_LABELS, type Task } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Kbd } from "@astryxdesign/core/Kbd";
import { List, ListItem } from "@astryxdesign/core/List";
import { HStack, StackItem, VStack } from "@astryxdesign/core/Stack";
import { draftKey, useDraft } from "./drafts.ts";
import { TextArea } from "@astryxdesign/core/TextArea";
import { WithClip } from "./files.tsx";
import { colorVars, spacingVars } from "@astryxdesign/core/theme/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { act, later } from "./store.ts";
import { kindOf, openAsk, questionOf } from "./view.ts";

export function goLabel(t: Task, has: boolean): string {
  const k = kindOf(t);
  const a = openAsk(t);
  if (k === "ask" && a?.kind === "permission") return "許可する";
  if (k === "ask") return "答える";
  if (k === "rev") return has ? "修正" : "完了";
  if (k === "def" && has && !t.labels.some((l) => FIXED_DEFINITION_LABELS.includes(l))) return "修正"; // the definition is redrafted with the comment, not started
  return "進める"; // the comment, if any, is kept on the task with the decision
}

const LETTERS = "ABCDEFG";

// Kbd's own colours are for the page; on a filled button they are unreadable, so it takes the button's text colour.
const ON_PRIMARY = { "--color-text-primary": "currentColor", "--color-neutral": "transparent", "--color-border-emphasized": "currentColor" } as CSSProperties;
export const SubmitHint = () => <span style={ON_PRIMARY}><Kbd keys="mod+enter" /></span>;

// The main button of the card the keys act on, by task id: the keys do what it says, typed comment included.
const mainOf = new Map<string, () => void>();
export const pressMain = (taskId: string): void => mainOf.get(taskId)?.();

const styles = stylex.create({
  // stays at the bottom of the scrolling pane (past its padding) while any of its card is on screen
  dock: {
    position: "sticky",
    bottom: `calc(-1 * ${spacingVars["--spacing-4"]})`,
    zIndex: 1,
    paddingBlock: spacingVars["--spacing-2"],
    backgroundColor: colorVars["--color-background-card"],
  },
});

/** The agent's options for a question, as buttons (a〜g on the keyboard). */
export function Options({ t, comment = "", keys = true }: { t: Task; comment?: string; keys?: boolean }) {
  const q = questionOf(openAsk(t)!);
  return (
    <List density="compact" hasDividers edge="flush">
      {q.opts.map((o, i) => (
        <ListItem
          key={i}
          itemKey={i}
          onClick={() => void act(t, "go", comment, i)}
          startContent={keys ? <Kbd keys={LETTERS[i]!.toLowerCase()} /> : undefined}
          label={o.label}
          description={o.description}
          endContent={q.rec === i ? <Badge variant="info" label="推奨" /> : undefined}
          {...({ "data-testid": "option" } as object)}
        />
      ))}
    </List>
  );
}

/**
 * `keys`: this card takes the keys and shows their hints (one card at a time: see `keyedItem`).
 * `isDocked`: in a long card, the comment and the buttons stick to the bottom of the screen (the options of a
 * question stay in the card: they can be as tall as the screen).
 */
export function ActionBar({ t, withLater, keys = true, isDocked = false, isStale = false, end }: { t: Task; withLater: boolean; keys?: boolean; isDocked?: boolean; isStale?: boolean; end?: ReactNode }) {
  const hint = (k: string) => (keys ? <Kbd keys={k} /> : undefined);
  const [comment, setComment] = useDraft(draftKey("comment", t.id));
  const has = !!comment.trim();
  const isQuestion = kindOf(t) === "ask" && openAsk(t)?.kind === "question";
  const isPermission = kindOf(t) === "ask" && openAsk(t)?.kind === "permission";
  // an output with a send still to do: approve and send, or approve only (the person sends). The org's setting leads.
  const toSend = kindOf(t) === "rev" && !!t.output?.send;
  const sends = t.sendsOnApproval !== false;
  const approveLabel = (send: boolean) => (send ? "承認して送る" : "承認だけ");
  const go = (send = toSend && !has ? sends : undefined) => void act(t, "go", comment, undefined, send).then(() => setComment(""));
  useEffect(() => {
    if (!keys) return;
    const press = () => go();
    mainOf.set(t.id, press);
    return () => void (mainOf.get(t.id) === press && mainOf.delete(t.id));
  });
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && (!isQuestion || has)) e.preventDefault(), go();
    if (e.key === "Escape") e.currentTarget.blur();
  };
  return (
    <>
      {isQuestion ? <Options t={t} comment={comment} keys={keys} /> : null}
      <VStack gap={2} xstyle={isDocked && styles.dock}>
        <WithClip t={t}>
          <TextArea label="コメント" isLabelHidden rows={2} placeholder="コメント(任意)" value={comment} onChange={setComment} {...({ onKeyDown } as object)} />
        </WithClip>
        <HStack gap={1} wrap="wrap" vAlign="center">
          <Button variant="primary" size="sm" label={toSend && !has ? approveLabel(sends) : isStale && !has ? "進める" : goLabel(t, has)} isDisabled={isQuestion && !has} onClick={() => go()} endContent={keys ? <SubmitHint /> : undefined} {...({ "data-testid": "go" } as object)} />
          {toSend && !has ? <Button size="sm" label={approveLabel(!sends)} tooltip={sends ? "送らずに承認する(自分で送る)" : "承認して、agent に送らせる"} onClick={() => go(!sends)} {...({ "data-testid": "go-other" } as object)} /> : null}
          {isStale ? (
            <Button size="sm" label="止める" tooltip="この仕事をやめる(アーカイブ)" onClick={() => void act(t, "archive", comment)} endContent={hint("x")} />
          ) : (
            <>
              <Button size="sm" label={isPermission ? "許可しない" : "棄却"} tooltip="進めない。次の手は agent が考え、必要ならあなたに聞く" onClick={() => void act(t, "reject", comment)} endContent={hint("r")} />
              <Button size="sm" label="完了済み" tooltip={toSend ? (sends ? "承認して、agent が下の送信をしてから Done にする" : "承認して Done にする(送らないので自分で送る)") : "もう終わっている(外で済んだ)ので Done にする"} onClick={() => void act(t, "done", comment)} endContent={hint("d")} />
              <Button size="sm" label="アーカイブ" onClick={() => void act(t, "archive", comment)} endContent={hint("x")} />
              {withLater ? <Button size="sm" variant="ghost" label="後回し" onClick={() => void later(t, comment)} endContent={hint("l")} /> : null}
            </>
          )}
          {end ? <><StackItem size="fill" />{end}</> : null}
        </HStack>
      </VStack>
    </>
  );
}
