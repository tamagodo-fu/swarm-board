// Inbox (table-inbox): the conversation on the left, the list of what waits on you on the right.
// A task picked in the list puts its card into the conversation.
// The Chief of Staff shows one item at a time (the current one), with the conversation and the compose box under it.
// Once you decide something, or ask for the flow again, the current item moves to the end of the conversation.
import type { InboxItem, Task } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Layout, LayoutContent, LayoutFooter, LayoutPanel } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { ResizeHandle, useResizable } from "@astryxdesign/core/Resizable";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { ChatMessage, ChatMessageBubble, ChatMessageList, ChatMessageMetadata, ChatSystemMessage } from "@astryxdesign/core/Chat";
import { Spinner } from "@astryxdesign/core/Spinner";
import { ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { chatLines, REPLY_TIMEOUT_MS, timedOut, waitingSince, type ChatLine } from "./chat-model.ts";
import { cardsByLine } from "./chat-cards.ts";
import { ChatDrop, LineFiles } from "./chat-files.tsx";
import { Compose } from "./compose.tsx";
import { KindBadge } from "./detail.tsx";
import { draftWeeks } from "./initiative-model.ts";
import { ReportCard, reportTitle } from "./report.tsx";
import { currentItem, listedTasks, resumeFlow, S, set, showCard, shownReport, type LogEntry } from "./store.ts";
import { ApproachTags, CardTitle, ItemCard, openInBoard } from "./item-card.tsx";
import { StateLabel } from "./icons.tsx";
import { TaskId } from "./org-mark.tsx";
import { StartNote } from "./start.tsx";
import { age, agentOf, attention, colOf, historyLines, kindOf, mdhm, openAsk, permissionOf, questionOf, splitHistory, stampJst, stateLabel, who } from "./view.ts";

const tid = (id: string) => ({ "data-testid": id }) as object;

function sub(t: Task): string {
  const a = attention(t);
  const ask = openAsk(t);
  if (a === "rev") return !t.output ? "レビュー待ち(output はありません)" : t.output.to ? "送る文面ができました。レビューしてください" : "output ができました。レビューしてください";
  if (a === "wait" && ask) return ask.kind === "question" ? questionOf(ask).q : `${permissionOf(ask).what}の許可: ${permissionOf(ask).cmd.split(/\s+/).slice(0, 3).join(" ")} …`;
  if (a === "wait") return "定義を下書きしました。この定義で進めてよいか";
  if (a === "land") return "承認済み。送信中";
  if (t.state.name === "Triage") return "定義を下書き中";
  return t.lease ? `${agentOf(t)} が作業中` : stateLabel(t.state.name);
}

// ---- the list on the left ----
function Row({ t, n, testid, isCurrent, snoozed }: { t: Task; n: number; testid: string; isCurrent: boolean; snoozed: boolean }) {
  const k = kindOf(t);
  return (
    <ListItem
      itemKey={t.id}
      isSelected={isCurrent}
      onClick={() => void showCard(t.id)}
      startContent={
        <VStack gap={0.5} hAlign="start">
          {k ? <KindBadge k={k} /> : attention(t) === "land" ? <StatusDot variant="success" label="送信中" /> : <StateLabel col={colOf(t)} />}
          <ApproachTags t={t} />
        </VStack>
      }
      label={<Text maxLines={1}><TaskId t={t} /> {t.title}</Text>}
      description={`${snoozed ? "後回し · " : ""}${sub(t)}`}
      endContent={
        <VStack gap={0.5} hAlign="end">
          <Text type="supporting" color="secondary" hasTabularNumbers>{age(t.stateChangedAt)}</Text>
          {n <= 9 ? <Kbd keys={`ctrl+${n}`} /> : null}
        </VStack>
      }
      {...tid(testid)}
    />
  );
}

function Queue() {
  const cur = currentItem();
  const working = S.tasks.filter((t) => attention(t) === "work");
  const landing = S.tasks.filter((t) => attention(t) === "land");
  const head = (title: string, n: number) => <Text type="label" color="secondary">{title} · {n}</Text>;
  const reports = draftWeeks(S.drafts);
  const report = shownReport();
  // the row marked and numbered is the one the keys of that number pick (`listedTasks`)
  const listed = listedTasks();
  const chosen = report ? undefined : (listed.find((t) => t.id === S.picked) ?? cur?.task)?.id;
  const row = (t: Task, testid: string, key: string, snoozed = false) => (
    <Row key={key} t={t} n={listed.indexOf(t) + 1} testid={testid} isCurrent={t.id === chosen} snoozed={snoozed} />
  );
  return (
    <VStack gap={4}>
      <List density="compact" header={head("あなた待ち", S.inbox.length + reports.length)}>
        {reports.map((r) => (
          <ListItem key={r.week} itemKey={r.week} isSelected={report?.week === r.week} onClick={() => set({ report: r.week, picked: null, flowAt: new Date().toISOString() })} label={reportTitle(r.week)} description={`${r.drafts.length} 件の下書き`} {...tid("report-row")} />
        ))}
        {S.inbox.map((i) => row(i.task, "inbox-row", `${i.task.id}-${i.kind}`, i.snoozed))}
      </List>
      {working.length ? <List density="compact" header={head("作業中", working.length)}>{working.map((t) => row(t, "task-row", t.id))}</List> : null}
      {landing.length ? <List density="compact" header={head("送信中", landing.length)}>{landing.map((t) => row(t, "task-row", t.id))}</List> : null}
    </VStack>
  );
}

// ---- the reading pane: conversation + the current item ----
/** A task you opened that waits on nothing: where it is, who has it and what happened last. */
function SummaryCard({ t }: { t: Task }) {
  const events = S.events.get(t.id) ?? [];
  const worker = t.lease?.agent ?? t.delegate;
  return (
    <Card padding={4} elevation="low" {...tid("chat-summary")}>
      <VStack gap={2}>
        <CardTitle t={t} />
        <Text>{`状態: ${t.landing ? "承認済み。送信中" : stateLabel(t.state.name)} · 担当: ${worker ?? "なし"}${t.lease ? "(作業中)" : ""}`}</Text>
        <StartNote id={t.id} offer="always" />
        {historyLines(events).slice(-3).map(({ e, text }) => (
          <VStack key={e.id} gap={0.5} {...tid("history-line")}>
            <Text type="supporting" color="secondary">{mdhm(e.createdAt)} · {who(e)}</Text>
            <Text maxLines={3}>{text}</Text>
          </VStack>
        ))}
        <HStack hAlign="end"><Button variant="ghost" size="sm" label="経緯を開く" onClick={() => void openInBoard(t.id)} /></HStack>
      </VStack>
    </Card>
  );
}

type CardState = { t: Task; item?: InboxItem; result?: string };

/** The card of a task under a line: what you did with it since that line, the decision it waits for, or (for
 * one you opened from the list) its summary. */
function cardOf(ref: string, line: FeedLine): CardState | null {
  const t = S.tasks.find((x) => x.identifier === ref);
  if (!t) return null;
  // lines of this session carry no seq: a result after one came later on this screen
  const result = S.log.findLast((e) => e.task === t.id && e.result && (line.seq === undefined ? e.at >= line.at : e.seq >= line.seq))?.result;
  if (result) return { t, result };
  const item = S.inbox.find((i) => i.task.id === t.id);
  return item || line.kind === "card" ? { t, item } : null;
}

function ChatCard({ c }: { c: CardState }) {
  if (c.item) return <ItemCard key={`${c.t.id}-${c.item.kind}`} i={c.item} inChat />;
  if (!c.result) return <SummaryCard t={c.t} />;
  return (
    <Card variant="muted" padding={3} {...tid("chat-result")}>
      <HStack gap={2} vAlign="center" wrap="wrap">
        <Text>✓ {c.result}</Text>
        <Link onClick={() => void showCard(c.t.id)}>{`${c.t.identifier} ${c.t.title}`}</Link>
      </HStack>
    </Card>
  );
}

/** Lines of the conversation kept open above the current item. */
const RECENT = 4;

type FeedLine = Omit<ChatLine, "kind"> & { kind: ChatLine["kind"] | "done" | "card"; seq?: number; task?: string; haste?: boolean };

const SESSION_KIND: Record<LogEntry["w"], FeedLine["kind"]> = { you: "you", "chief-of-staff": "reply", done: "done", card: "card" };

/**
 * The saved conversation and this session's lines in the order they happened, split where the chat starts:
 * the lines from your first message in this session (or from a line still waiting for its answer) stay
 * under the current item, next to the compose box. Lines being sent come last.
 */
function feed() {
  const all = chatLines(S.conversation, S.outgoing);
  const n = S.conversation.length;
  const saved: FeedLine[] = all.slice(0, n).map((l, i) => ({ ...l, seq: S.conversation[i]!.seq }));
  // this session's lines answer what you did on screen, so nothing waits on them
  const refsOf = (e: LogEntry) => (e.w === "card" ? S.tasks.filter((t) => t.id === e.task).map((t) => t.identifier) : []);
  const session: FeedLine[] = S.log.map((e) => ({ kind: SESSION_KIND[e.w], h: e.h, at: e.at, refs: refsOf(e), answered: true, task: e.task, haste: e.haste }));
  const now = new Date().toISOString();
  const since = waitingSince(all, now);
  const open = saved.find((l) => l.kind === "you" && !l.answered && l.at === since);
  const from = S.chatFrom ?? (open ? { seq: open.seq! - 1, at: open.at } : null);
  const inChat = (l: FeedLine) => !!from && (l.seq !== undefined ? l.seq > from.seq : l.at >= from.at);
  const lines = [...saved, ...session].sort((a, b) => a.at.localeCompare(b.at));
  return { before: lines.filter((l) => !inChat(l)), chat: [...lines.filter(inChat), ...all.slice(n)], since, now };
}

function Refs({ refs }: { refs: string[] }) {
  return (
    <HStack gap={2} wrap="wrap">
      {refs.map((r) => {
        const t = S.tasks.find((x) => x.identifier === r);
        return t ? <Link key={r} onClick={() => void showCard(t.id)} {...tid("task-ref")}>{`${r} ${t.title}`}</Link> : <Text key={r} type="code">{r}</Text>;
      })}
    </HStack>
  );
}

function Note({ children, testid }: { children: ReactNode; testid: string }) {
  return (
    <HStack gap={1} vAlign="center" {...tid(testid)}>
      <Icon icon={ExclamationTriangleIcon} size="sm" color="secondary" />
      <Text type="supporting" color="secondary">{children}</Text>
    </HStack>
  );
}

const STATUS = { sending: "sending", failed: "error" } as const;
/** Your bubbles stand apart from the Chief of Staff's (gray), as in a messenger. */
const MINE = { background: "#0a7cff", color: "#ffffff" } as const;

/** Yours and the Chief of Staff's replies are bubbles; a report of a ledger change is a notice in between. */
function Line({ e, now }: { e: FeedLine; now: string }) {
  if (e.kind === "card") return null; // the card under it says it all
  if (e.kind === "you")
    return (
      <ChatMessage sender="user" {...tid("you-line")}>
        <ChatMessageBubble style={MINE}>{e.h}</ChatMessageBubble>
        {e.files?.length ? <LineFiles message={e.message} files={e.files} /> : null}
        <ChatMessageMetadata timestamp={stampJst(e.at)} status={e.sending ? STATUS[e.sending] : undefined} />
        {e.sending === "failed" ? <Note testid="send-failed">送れませんでした。もう一度送ってください</Note> : null}
        {timedOut(e as ChatLine, now) ? <Note testid="chief-of-staff-failed">Chief of Staff から 5 分たっても返事がありません。返事を書けなかったようです。もう一度送ってください</Note> : null}
      </ChatMessage>
    );
  if (e.kind === "done")
    return (
      <VStack gap={1} {...tid("done-line")}>
        <Text type="supporting" color="secondary">✓ {e.h} · {stampJst(e.at)}</Text>
        {e.task ? <StartNote id={e.task} offer={e.haste ? "haste" : "never"} /> : null}
      </VStack>
    );
  if (e.kind === "report")
    return (
      <ChatSystemMessage {...tid("report-line")}>
        <VStack gap={1}>
          <Text type="supporting" color="secondary">Chief of Staff の報告(DB の変化) · {stampJst(e.at)}</Text>
          {e.refs.length ? <Refs refs={e.refs} /> : null}
          <Text textWrap="pretty" color="secondary">{e.h}</Text>
        </VStack>
      </ChatSystemMessage>
    );
  return (
    <ChatMessage sender="assistant" name="Chief of Staff" {...tid("chief-of-staff-line")}>
      <ChatMessageBubble>
        <VStack gap={1}>
          {e.refs.length ? <Refs refs={e.refs} /> : null}
          <Text textWrap="pretty">{e.h}</Text>
        </VStack>
      </ChatMessageBubble>
      <ChatMessageMetadata timestamp={stampJst(e.at)} />
    </ChatMessage>
  );
}

function Waiting() {
  return (
    <ChatMessage sender="assistant" name="Chief of Staff" {...tid("chief-of-staff-waiting")}>
      <ChatMessageBubble variant="ghost">
        <HStack gap={2} vAlign="center">
          <Spinner size="sm" />
          <Text color="secondary">Chief of Staff が調べています…(簡単な質問は数秒、それ以外は数十秒かかります)</Text>
        </HStack>
      </ChatMessageBubble>
    </ChatMessage>
  );
}

/** Re-renders when the oldest line waiting for an answer runs out of time. */
function useTimeout(since: string | null): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!since) return;
    const id = window.setTimeout(() => tick((n) => n + 1), Date.parse(since) + REPLY_TIMEOUT_MS - Date.now() + 100);
    return () => window.clearTimeout(id);
  }, [since]);
}

function Conversation() {
  const ref = useRef<HTMLDivElement>(null);
  const cur = currentItem();
  const report = shownReport();
  const { before, chat, since, now } = feed();
  useTimeout(since);
  // Focus: the last few lines stay open; the rest fold up by day, to open when needed.
  const history = splitHistory(before, RECENT);
  const cards = cardsByLine<FeedLine>(chat, (r, l) => !!cardOf(r, l)).map((refs, n) => refs.map((r) => cardOf(r, chat[n]!)!));
  // The lines from here on are under the current item.
  const { flowAt } = S;
  const after = flowAt ? chat.findIndex((l) => l.at > flowAt) : 0;
  const split = after < 0 ? chat.length : after;
  // The head of the flow has its card in the conversation under its place: it is not shown twice. A card of it
  // further up is dropped instead, so that the head is where the flow is.
  const inTalk = cards.slice(split).flat().some((c) => c.item && c.item === cur);
  const slot = report ? <ReportCard report={report} /> : !cur ? <Text color="secondary">今あなたに要るものはありません。agent が進めています。</Text> : inTalk ? null : <ItemCard key={`${cur.task.id}-${cur.kind}`} i={cur} />;
  // one flat keyed list: a line keeps its card (and a half-typed comment) when the current item moves past it
  const rows = chat.map((e, n) => (
    <Fragment key={`c${n}`}>
      <Line e={e} now={now} />
      {cards[n]!.filter((c) => report || inTalk || !c.item || c.item !== cur).map((c) => <ChatCard key={c.t.id} c={c} />)}
    </Fragment>
  ));
  rows.splice(split, 0, <Fragment key="flow">{slot}</Fragment>);
  // The conversation stays at its end; a card taller than the pane that ends it is read from its title.
  const slotEnds = split === chat.length && (!!report || (!!cur && !inTalk));
  const endsInCard = !since && (!chat.length || slotEnds || !!cards.at(-1)?.length);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const last = endsInCard ? [...el.querySelectorAll('[data-testid="current"], [data-testid="report"], [data-testid="chat-card"]')].at(-1) : undefined;
    const above = last ? el.getBoundingClientRect().top - last.getBoundingClientRect().top : 0;
    if (above > 0) el.scrollTop -= above;
  }, [before.length, chat.length, since, cur?.task.id, report?.week, S.log.at(-1)?.at, flowAt]);
  return (
    <Layout
      height="fill"
      contentWidth={860}
      content={
        <LayoutContent ref={ref} padding={4}>
          <VStack gap={3}>
            {history.older.map((g) => (
              <Collapsible key={g.day} defaultIsOpen={false} chevronPosition="start" trigger={<Text type="supporting" color="secondary">{`${g.day} · ${g.lines.length} 件`}</Text>}>
                <VStack gap={3}>{g.lines.map((e, n) => <Line key={n} e={e} now={now} />)}</VStack>
              </Collapsible>
            ))}
            {history.recent.map((e, n) => <Line key={`r${n}`} e={e} now={now} />)}
            <ChatMessageList align="top" gap={3} isStreaming={!!since} aria-label="Chief of Staff との会話" {...tid("chat")}>
              {rows}
              {since ? <Waiting /> : null}
              {!report && cur && !inTalk && split < chat.length ? (
                <HStack hAlign="center">
                  <Button size="sm" label={`次の判断に戻る(あと ${S.inbox.length} 件)`} onClick={() => resumeFlow()} />
                </HStack>
              ) : null}
            </ChatMessageList>
          </VStack>
        </LayoutContent>
      }
      footer={<LayoutFooter hasDivider><Compose key={S.org?.id} orgId={S.org?.id ?? null} /></LayoutFooter>}
    />
  );
}

/** The chat is the Inbox: the Chief of Staff brings one item at a time into the conversation, you answer and move on. */
export function InboxView() {
  const pane = useResizable({ defaultSize: 400, minSize: 320 });
  return (
    <ChatDrop>
      <Layout
        height="fill"
        content={<Conversation />}
        end={
          <>
            <ResizeHandle direction="horizontal" isReversed hasDivider pillPlacement="end" resizable={pane.props} label="タスク一覧の幅" />
            <LayoutPanel resizable={pane.props} padding={0} isScrollable={false} role="complementary" label="タスク">
              <Layout height="fill" content={<LayoutContent padding={2}><Queue /></LayoutContent>} />
            </LayoutPanel>
          </>
        }
      />
    </ChatDrop>
  );
}
