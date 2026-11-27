// What you can do to a task that waits on you: answer / go with a comment, reject, done, archive, later.
// Shared by the Inbox's current item and the board's peek.
import type { Task } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Kbd } from "@astryxdesign/core/Kbd";
import { List, ListItem } from "@astryxdesign/core/List";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextArea } from "@astryxdesign/core/TextArea";
import { useState, type KeyboardEvent } from "react";
import { act, later } from "./store.ts";
import { kindOf, openAsk, questionOf } from "./view.ts";

export function goLabel(t: Task, has: boolean): string {
  const k = kindOf(t);
  const a = openAsk(t);
  if (k === "ask" && a?.kind === "permission") return "許可";
  if (k === "ask") return "コメントで答える";
  if (k === "rev") return has ? "コメントを渡して直させる" : "このまま完了";
  return "進める"; // the comment, if any, is kept on the task with the decision
}

const LETTERS = "ABCDEFG";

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

/** `keys`: show the keyboard hints (the keys act on the head of the flow only). */
export function ActionBar({ t, withLater, keys = true }: { t: Task; withLater: boolean; keys?: boolean }) {
  const hint = (k: string) => (keys ? <Kbd keys={k} /> : undefined);
  const [comment, setComment] = useState("");
  const has = !!comment.trim();
  const isQuestion = kindOf(t) === "ask" && openAsk(t)?.kind === "question";
  const go = () => void act(t, "go", comment).then(() => setComment(""));
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && (!isQuestion || has)) e.preventDefault(), go();
    if (e.key === "Escape") e.currentTarget.blur();
  };
  return (
    <VStack gap={2}>
      {isQuestion ? <Options t={t} comment={comment} keys={keys} /> : null}
      <TextArea label="コメント" isLabelHidden rows={2} placeholder="コメント(任意)" value={comment} onChange={setComment} {...({ onKeyDown } as object)} />
      <HStack gap={1} wrap="wrap">
        <Button variant="primary" size="sm" label={goLabel(t, has)} isDisabled={isQuestion && !has} onClick={go} tooltip="⌘↵" {...({ "data-testid": "go" } as object)} />
        <Button size="sm" label="棄却" tooltip="進めない。次の手は agent が考え、必要ならあなたに聞く" onClick={() => void act(t, "reject", comment)} endContent={hint("r")} />
        <Button size="sm" label="完了済み" tooltip="もう終わっている(外で済んだ)ので Done にする" onClick={() => void act(t, "done", comment)} endContent={hint("d")} />
        <Button size="sm" label="アーカイブ" onClick={() => void act(t, "archive", comment)} endContent={hint("x")} />
        {withLater ? <Button size="sm" variant="ghost" label="後回し" onClick={() => void later(t, comment)} endContent={hint("l")} /> : null}
      </HStack>
    </VStack>
  );
}
