// Inbox (table-inbox): the conversation on the left, the list of what waits on you on the right.
// A task picked in the list puts its card into the conversation.
// The secretary shows one item at a time (the current one), with the conversation and the compose box under it.
import type { InboxItem, Task } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutFooter, LayoutPanel } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { ResizeHandle, useResizable } from "@astryxdesign/core/Resizable";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Heading, Text } from "@astryxdesign/core/Text";
import { ChatMessage, ChatMessageBubble, ChatMessageList, ChatMessageMetadata, ChatSystemMessage } from "@astryxdesign/core/Chat";
import { Spinner } from "@astryxdesign/core/Spinner";
import { ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { chatLines, REPLY_TIMEOUT_MS, timedOut, waitingSince, type ChatLine } from "./chat-model.ts";
import { ActionBar } from "./actions.tsx";
import { cardsByLine } from "./chat-cards.ts";
import { Compose } from "./compose.tsx";
import { AskBody, DefinitionList, KindBadge, OutputCard } from "./detail.tsx";
import { draftWeeks } from "./initiative-model.ts";
import { ReportCard, reportTitle } from "./report.tsx";
import { currentItem, loadEvents, S, set, showCard, shownReport, type LogEntry } from "./store.ts";
import { LinkedText } from "./linked-text.tsx";
import { StartNote } from "./start.tsx";
import { age, agentOf, attention, clipText, historyLines, kindOf, mdhm, openAsk, permissionOf, questionOf, safeUrl, splitHistory, stampJst, stateLabel, who } from "./view.ts";

const tid = (id: string) => ({ "data-testid": id }) as object;

function sub(t: Task): string {
  const a = attention(t);
  const ask = openAsk(t);
  if (a === "rev") return !t.output ? "レビュー待ち(output はありません)" : t.output.to ? "送る文面ができました。レビューしてください" : "output ができました。レビューしてください";
  if (a === "wait" && ask) return ask.kind === "question" ? questionOf(ask).q : `${permissionOf(ask).what}の許可: ${permissionOf(ask).cmd.split(/\s+/).slice(0, 3).join(" ")} …`;
  if (a === "wait") return "定義を下書きしました。この定義で進めてよいか";
  if (a === "land") return "承認済み。送信中";
  if (t.state.name === "Triage") return "定義を下書き中";
  return t.lease ? `${agentOf(t)} が作業中` : t.state.name;
}

/** The whole of a task (properties, full text, history) is the board's peek. */
async function openInBoard(id: string): Promise<void> {
  await loadEvents(id);
  set({ view: "board", boardProj: "", cur: id });
}

// ---- the list on the left ----
function Row({ t, testid, isCurrent, snoozed }: { t: Task; testid: string; isCurrent: boolean; snoozed: boolean }) {
  const k = kindOf(t);
  return (
    <ListItem
      itemKey={t.id}
      isSelected={isCurrent}
      onClick={() => void showCard(t.id)}
      startContent={k ? <KindBadge k={k} /> : <StatusDot variant={attention(t) === "land" ? "success" : "accent"} label={attention(t) === "land" ? "送信中" : "作業中"} />}
      label={<Text maxLines={1}><Text type="supporting" color="secondary">{t.identifier}</Text> {t.title}</Text>}
      description={`${snoozed ? "後回し · " : ""}${sub(t)}`}
      endContent={<Text type="supporting" color="secondary" hasTabularNumbers>{age(t.stateChangedAt)}</Text>}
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
  return (
    <VStack gap={4}>
      <List density="compact" header={head("あなた待ち", S.inbox.length + reports.length)}>
        {reports.map((r) => (
          <ListItem key={r.week} itemKey={r.week} isSelected={report?.week === r.week} onClick={() => set({ report: r.week })} label={reportTitle(r.week)} description={`${r.drafts.length} 件の下書き`} {...tid("report-row")} />
        ))}
        {S.inbox.map((i) => <Row key={`${i.task.id}-${i.kind}`} t={i.task} testid="inbox-row" isCurrent={i === cur && !report} snoozed={i.snoozed} />)}
      </List>
      {working.length ? <List density="compact" header={head("作業中", working.length)}>{working.map((t) => <Row key={t.id} t={t} testid="task-row" isCurrent={false} snoozed={false} />)}</List> : null}
      {landing.length ? <List density="compact" header={head("送信中", landing.length)}>{landing.map((t) => <Row key={t.id} t={t} testid="task-row" isCurrent={false} snoozed={false} />)}</List> : null}
    </VStack>
  );
}

// ---- the reading pane: conversation + the current item ----
function intro(i: InboxItem): ReactNode {
  const t = i.task;
  const ag = agentOf(t);
  if (i.kind === "review") return !t.output ? "レビュー待ちです。" : `${ag} の output ができました。${t.output.to ? "外に出す前に見てください。" : ""}`;
  if (i.kind === "ask") {
    const doing = (i.ask && (i.ask.kind === "question" ? questionOf(i.ask).doing : permissionOf(i.ask).doing)) || "";
    return `${ag} が作業の途中で、あなたの判断を 1 つ待っています${doing ? `(${doing})` : ""}。`;
  }
  return `${ag} が定義を下書きしました。`;
}

/** Why the task exists: the task it was split from, what was written when it was filed, and its sources. */
function Background({ t }: { t: Task }) {
  const parent = t.parentId ? S.tasks.find((x) => x.id === t.parentId) : undefined;
  const text = (t.description || parent?.description || "").trim();
  const sources = t.attachments.length ? t.attachments : parent?.attachments ?? [];
  const short = clipText(text, 280);
  const [all, setAll] = useState(false);
  return (
    <VStack gap={1} {...tid("background")}>
      <Text type="supporting" color="secondary">起票の背景</Text>
      {parent ? (
        <Text>
          <Link onClick={() => void showCard(parent.id)}>{`${parent.identifier} ${parent.title}`}</Link> を分けた 1 つです。
        </Text>
      ) : null}
      {short ? <Text textWrap="pretty" color="secondary"><LinkedText text={all ? text : short} /></Text> : !parent ? <Text color="secondary">起票の時に背景が書かれていません。</Text> : null}
      {short !== text && !all ? <Link onClick={() => setAll(true)}>全文を開く</Link> : null}
      {sources.length ? (
        <HStack gap={2} wrap="wrap">
          <Text type="supporting" color="secondary">出典</Text>
          {sources.map((a) => <Link key={a.url} href={safeUrl(a.url)} target="_blank" rel="noopener">{a.title || a.url.replace(/^https?:\/\//, "").slice(0, 60)}</Link>)}
        </HStack>
      ) : null}
    </VStack>
  );
}

/** The decision on one item: in the one-at-a-time flow, and under the secretary's line that talks about it. */
function ItemCard({ i, inChat = false }: { i: InboxItem; inChat?: boolean }) {
  const t = i.task;
  const body = openAsk(t) ? <AskBody t={t} /> : i.kind === "definition" ? (t.definition ? <DefinitionList t={t} /> : <Text>定義の案はまだありません</Text>) : t.output ? <OutputCard t={t} /> : <Text>output はありません</Text>;
  return (
    <Card padding={4} elevation="low" {...tid(inChat ? "chat-card" : "current")}>
      <VStack gap={3}>
        <HStack hAlign="between" vAlign="center">
          <Text type="supporting" color="secondary" {...(inChat ? {} : tid("remaining"))}>{inChat ? "Chief of Staff · あなたの判断待ち" : `Chief of Staff · あと ${S.inbox.length} 件`}</Text>
          {kindOf(t) ? <KindBadge k={kindOf(t)!} /> : null}
        </HStack>
        <Link onClick={() => void openInBoard(t.id)} {...tid("ref")}>{`${t.identifier}${t.project ? ` · ${t.project}` : ""} · ${t.title}`}</Link>
        <Background t={t} />
        <Text>{intro(i)}</Text>
        {body}
        <ActionBar key={`${t.id}-${i.kind}`} t={t} withLater keys={i === currentItem()} />
        <HStack hAlign="end"><Button variant="ghost" size="sm" label="経緯を開く" onClick={() => void openInBoard(t.id)} /></HStack>
      </VStack>
    </Card>
  );
}

/** A task you opened that waits on nothing: where it is, who has it and what happened last. */
function SummaryCard({ t }: { t: Task }) {
  const events = S.events.get(t.id) ?? [];
  const worker = t.lease?.agent ?? t.delegate;
  return (
    <Card padding={4} elevation="low" {...tid("chat-summary")}>
      <VStack gap={2}>
        <Link onClick={() => void openInBoard(t.id)}>{`${t.identifier}${t.project ? ` · ${t.project}` : ""} · ${t.title}`}</Link>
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
  if (c.item) return <ItemCard i={c.item} inChat />;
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

const SESSION_KIND: Record<LogEntry["w"], FeedLine["kind"]> = { you: "you", sec: "reply", done: "done", card: "card" };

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
/** Your bubbles stand apart from the secretary's (gray), as in a messenger. */
const MINE = { background: "#0a7cff", color: "#ffffff" } as const;

/** Yours and the secretary's replies are bubbles; a report of a ledger change is a notice in between. */
function Line({ e, now }: { e: FeedLine; now: string }) {
  if (e.kind === "card") return null; // the card under it says it all
  if (e.kind === "you")
    return (
      <ChatMessage sender="user" {...tid("you-line")}>
        <ChatMessageBubble style={MINE}>{e.h}</ChatMessageBubble>
        <ChatMessageMetadata timestamp={stampJst(e.at)} status={e.sending ? STATUS[e.sending] : undefined} />
        {e.sending === "failed" ? <Note testid="send-failed">送れませんでした。もう一度送ってください</Note> : null}
        {timedOut(e as ChatLine, now) ? <Note testid="sec-failed">Chief of Staff から 5 分たっても返事がありません。返事を書けなかったようです。もう一度送ってください</Note> : null}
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
    <ChatMessage sender="assistant" name="Chief of Staff" {...tid("sec-line")}>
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
    <ChatMessage sender="assistant" name="Chief of Staff" {...tid("sec-waiting")}>
      <ChatMessageBubble variant="ghost">
        <HStack gap={2} vAlign="center">
          <Spinner size="sm" />
          <Text color="secondary">Chief of Staff が調べています…(DB を見るので数十秒かかります)</Text>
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
  // The head of the flow already has its card in the conversation: it is not shown twice.
  const inTalk = cards.flat().some((c) => c.item && c.item === cur);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [before.length, chat.length, since, cur?.task.id, report?.week, S.log.at(-1)?.at]);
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
            {report ? <ReportCard report={report} /> : !cur ? <Text color="secondary">今あなたに要るものはありません。agent が進めています。</Text> : inTalk ? null : <ItemCard i={cur} />}
            {chat.length ? (
              <ChatMessageList align="top" gap={3} isStreaming={!!since} aria-label="Chief of Staff との会話" {...tid("chat")}>
                {chat.map((e, n) => (
                  <Fragment key={`c${n}`}>
                    <Line e={e} now={now} />
                    {cards[n]!.map((c) => <ChatCard key={c.t.id} c={c} />)}
                  </Fragment>
                ))}
                {since ? <Waiting /> : null}
              </ChatMessageList>
            ) : null}
          </VStack>
        </LayoutContent>
      }
      footer={<LayoutFooter hasDivider><Compose /></LayoutFooter>}
    />
  );
}

/** The chat is the Inbox: the secretary brings one item at a time into the conversation, you answer and move on. */
export function InboxView() {
  const pane = useResizable({ defaultSize: 400, minSize: 320 });
  return (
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
  );
}
