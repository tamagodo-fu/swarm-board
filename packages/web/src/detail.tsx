// The task's peek (経緯): properties, what it asks of you, its history, and what you can do.
// Same component in the Inbox reading pane and the board's right panel.
import type { Task } from "@swarm-board/core/types";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { DateInput } from "@astryxdesign/core/DateInput";
import { Divider } from "@astryxdesign/core/Divider";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Heading, Text } from "@astryxdesign/core/Text";
import { useInstructionDraft } from "./drafts.ts";
import { TextArea } from "@astryxdesign/core/TextArea";
import { Token } from "@astryxdesign/core/Token";
import { Markdown } from "@astryxdesign/core/Markdown";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { useState, type ComponentProps, type ReactNode } from "react";
import { ActionBar, SubmitHint } from "./actions.tsx";
import { Artifacts } from "./artifacts.tsx";
import { Attachments, FileDrop, WithClip } from "./files.tsx";
import { Clamped, FoldedMarkdown } from "./fold.tsx";
import { PriorityIcon } from "./icons.tsx";
import { LinkedText } from "./linked-text.tsx";
import { OutputDiff } from "./output-diff-view.tsx";
import { diffLines, previousOutputOf } from "./output-diff.ts";
import { leadOf } from "./review-model.ts";
import { StartNote } from "./start.tsx";
import { StateMenu } from "./state-menu.tsx";
import { initiativesOf } from "@swarm-board/core/initiatives";
import { initiativeName } from "./initiative-model.ts";
import { act, S, send, setBlocker, setInitiative, setPane, setResumeAfter, setResumeOn, stop, taskById, toast } from "./store.ts";
import {
  agentOf, colOf, historyLines, kindOf, leaseLeftMin, mdhm, openAsk, PANE_EFFORTS, PANE_MODELS, paneEffortOf, paneModelOf, permissionOf, PRIO, questionOf, safeUrl, who, type Kind } from "./view.ts";

const KIND: Record<Kind, [string, "warning" | "info" | "purple"]> = { ask: ["作業中の質問", "warning"], rev: ["納品前レビュー", "info"], def: ["定義", "purple"] };
const HEAD: Record<string, string> = {
  define: "agent が定義を下書き中", backlog: "On Hold(今は動かさない)", todo: "Todo(実行待ち)", doing: "In Progress", review: "In Review", done: "Done", archive: "Archived",
};

export const KindBadge = ({ k }: { k: Kind }) => <Badge variant={KIND[k][1]} label={KIND[k][0]} />;

function TaskLink({ id, children }: { id: string; children: ReactNode }) {
  return <Link onClick={(e) => (e.preventDefault(), void openDetail(id))}>{children}</Link>;
}

/** Opens a task in whichever panel is on screen (set by the view that shows the detail). */
let openDetail: (id: string) => void = () => {};

/** The task's own initiative; without one, the ones its project gives it are named in the empty selector. */
function InitiativeCell({ t }: { t: Task }) {
  const all = S.initiatives.filter((i) => i.orgId === t.orgId);
  if (!all.length) return <Text color="secondary">この Org には Initiative がありません</Text>;
  const inherited = t.initiative ? [] : initiativesOf(t, all);
  return (
    <Selector
      label="Initiative"
      isLabelHidden
      size="sm"
      placeholder={inherited.length ? `${inherited.map((i) => i.name).join("、")}(Project から)` : "Initiative(雑務なら無し)"}
      value={t.initiative}
      hasClear
      onChange={(v) => v !== t.initiative && void setInitiative(t, v)}
      options={[
        ...all.map((i) => ({ value: i.key, label: i.name })),
        // a key whose initiative is gone still shows what the task says
        ...(t.initiative && !all.some((i) => i.key === t.initiative) ? [{ value: t.initiative, label: initiativeName(all, t.orgId, t.initiative) }] : []),
      ]}
    />
  );
}

/** Model and effort of the task's next Claude Code pane. A running pane keeps what it was started with. */
function PaneSettings({ t }: { t: Task }) {
  const events = S.events.get(t.id) ?? [];
  const model = paneModelOf(events);
  const effort = paneEffortOf(events);
  return (
    <VStack gap={1}>
      <HStack gap={2} wrap="wrap">
        <Selector label="Model" isLabelHidden size="sm" width="8rem" value={model} onChange={(v) => v && v !== model && void setPane(t, "model", v)} options={PANE_MODELS} />
        <Selector label="Effort" isLabelHidden size="sm" width="8rem" placeholder="effort: 既定" value={effort ?? undefined} onChange={(v) => v && v !== effort && void setPane(t, "effort", v)} options={PANE_EFFORTS} />
      </HStack>
      {t.lease ? <Text type="supporting" color="secondary">作業中の pane は変わりません。次に起こす時から反映</Text> : null}
    </VStack>
  );
}

function ResumeOn({ t }: { t: Task }) {
  return (
    <DateInput
      label="Todo に戻す日"
      isLabelHidden
      hasClear
      size="sm"
      format="system_date"
      value={(t.resumeOn ?? undefined) as ComponentProps<typeof DateInput>["value"]}
      onChange={(v) => void setResumeOn(t, v ?? null)}
    />
  );
}

const incomingBlocks = (t: Task) => t.relations.filter((r) => r.type === "blocks" && r.direction === "incoming");

/** The tasks this one waits for: added from the open ones, taken off with ×. On Hold, whether it goes back by itself. */
function Blockers({ t }: { t: Task }) {
  const preds = incomingBlocks(t);
  const taken = new Set(preds.map((r) => r.taskId));
  const open = S.tasks.filter((x) => x.orgId === t.orgId && x.id !== t.id && !taken.has(x.id) && x.state.type !== "completed" && x.state.type !== "canceled");
  return (
    <VStack gap={1.5}>
      {preds.length ? (
        <HStack gap={1} wrap="wrap">
          {preds.map((r) => {
            const p = taskById(r.taskId);
            if (!p) return null;
            return (
              <HStack key={r.taskId} gap={0.5} vAlign="center">
                <TaskLink id={p.id}>{`${p.identifier}${t.blockedBy.includes(p.identifier) ? "" : "(終了)"}`}</TaskLink>
                <IconButton label={`${p.identifier} を先行から外す`} size="sm" variant="ghost" icon={<Icon icon={XMarkIcon} />} onClick={() => void setBlocker(t, p, true)} />
              </HStack>
            );
          })}
        </HStack>
      ) : null}
      <Selector
        label="先行を追加"
        isLabelHidden
        hasSearch
        size="sm"
        placeholder="先行を追加"
        value={undefined}
        options={open.map((x) => ({ value: x.id, label: `${x.identifier} ${x.title}` }))}
        onChange={(v) => {
          const p = v ? taskById(v) : undefined;
          if (p) void setBlocker(t, p);
        }}
      />
      {t.state.name === "Backlog" && preds.length ? <CheckboxInput label="終わったら Todo に戻す" value={t.resumeAfter} onChange={(v) => void setResumeAfter(t, v)} /> : null}
    </VStack>
  );
}

function Props({ t }: { t: Task }) {
  const g = (label: string, v: ReactNode) => (v ? <MetadataListItem label={label}>{v}</MetadataListItem> : null);
  const run = t.runs.find((r) => r.status === "running");
  const parent = t.parentId ? taskById(t.parentId) : undefined;
  const kids = t.children.map((id) => taskById(id)).filter((x): x is Task => !!x);
  const open = t.state.type !== "completed" && t.state.type !== "canceled";
  const relName = (r: Task["relations"][number]) => ({ blocks: "後続", related: "関連", duplicate: "重複" })[r.type];
  const others = t.relations.filter((r) => !(r.type === "blocks" && r.direction === "incoming"));
  return (
    <MetadataList label={{ position: "start", width: "7rem" }}>
      {g("ID", <Text type="code">{t.identifier}</Text>)}
      {g("Status", <StateMenu t={t} />)}
      {g("Priority", <HStack gap={1.5} vAlign="center"><PriorityIcon priority={t.priority} /><Text>{PRIO[t.priority]}</Text></HStack>)}
      {g("Due", t.dueDate)}
      {t.state.name === "Backlog" ? g("Todo に戻す日", <ResumeOn t={t} />) : null}
      {open || incomingBlocks(t).length ? g("先行", <Blockers t={t} />) : null}
      {g("Assignee", "あなた")}
      {g("Delegate", t.delegate || t.lease ? <Token size="sm" label={agentOf(t)} /> : null)}
      {g("Initiative", <InitiativeCell t={t} />)}
      {g("Project", t.project ? <Text type="code">{t.project}</Text> : null)}
      {open ? g("Model・Effort", <PaneSettings t={t} />) : null}
      {g("Run", S.starts[t.id] ? <StartNote id={t.id} offer="always" /> : null)}
      {g("Workspace", run?.herdrWorkspace ? <Text type="code">herdr {run.herdrWorkspace}{run.herdrPane ? ` · pane ${run.herdrPane}` : ""}</Text> : <Text color="secondary">起動した時に決まる</Text>)}
      {g("Labels", t.labels.length ? <HStack gap={1} wrap="wrap">{t.labels.map((l) => <Token key={l} size="sm" label={l} />)}</HStack> : null)}
      {g("Parent", parent ? <TaskLink id={parent.id}>{parent.identifier}</TaskLink> : null)}
      {g("Sub-issues", kids.length ? <HStack gap={2} wrap="wrap">{kids.map((k) => <TaskLink key={k.id} id={k.id}>{k.identifier}</TaskLink>)}</HStack> : null)}
      {g("Relations", others.length ? <HStack gap={2} wrap="wrap">{others.map((r) => <TaskLink key={r.taskId} id={r.taskId}>{`${relName(r)} ${r.identifier}`}</TaskLink>)}</HStack> : null)}
    </MetadataList>
  );
}

const Sec = ({ title, children }: { title: string; children: ReactNode }) => (
  <VStack gap={2}>
    <Text type="label" color="secondary">{title}</Text>
    {children}
  </VStack>
);

/** What becomes of `output.send`, by where the task is. */
function sendHead(t: Task): string {
  if (t.state.name === "In Review") return t.sendsOnApproval === false ? "自分で送る(承認しても送らない)" : "承認すると agent が送る";
  if (t.state.name === "Done") return "swarm-board からは送っていません。まだなら自分で送ってください";
  return t.sendPermitted ? "承認済み。agent が送る" : "未送信(agent に送る許可はありません)";
}

/** `isBrief` (the Inbox's card): the first point and the destination are above it, and a long body is folded. */
export function OutputCard({ t, isBrief = false }: { t: Task; isBrief?: boolean }) {
  const [isFull, setFull] = useState(false);
  if (!t.output) return null;
  const before = isBrief ? null : previousOutputOf(S.events.get(t.id) ?? [], t.output.body);
  const changes = before === null ? null : diffLines(before, t.output.body);
  const diff = changes?.some((l) => l.kind !== "same") && !isFull ? changes : null;
  const body = isBrief ? leadOf(t.output.body).rest : t.output.body;
  return (
    <Card variant="muted" padding={3}>
      <VStack gap={2}>
        {t.output.to && !isBrief ? <Text type="supporting" color="secondary">{t.output.to}</Text> : null}
        {diff ? <OutputDiff lines={diff} onFull={() => setFull(true)} /> : isBrief ? (body ? <FoldedMarkdown text={body} /> : null) : <Markdown density="compact" headingLevelStart={3}>{body}</Markdown>}
        {changes && isFull ? <Button size="sm" variant="ghost" label="前回との差分を見る" onClick={() => setFull(false)} /> : null}
        {t.output.send && !isBrief ? <Text display="block" weight="semibold"><span style={{ whiteSpace: "pre-wrap" }}>{`${sendHead(t)}: ${t.output.send}`}</span></Text> : null}
        <Artifacts t={t} isBrief={isBrief} />
      </VStack>
    </Card>
  );
}

/** `isBrief`: the outcome is above it, and long values are cut at two lines. */
export function DefinitionList({ t, isBrief = false }: { t: Task; isBrief?: boolean }) {
  if (!t.definition) return null;
  const { outcome, acceptance, deliverableForm } = t.definition;
  const value = (lines: string[]) => (isBrief ? <Clamped lines={lines} /> : lines.join(" / "));
  return (
    <MetadataList label={{ position: "start", width: "7rem" }}>
      {isBrief ? null : <MetadataListItem label="終わった状態">{outcome}</MetadataListItem>}
      <MetadataListItem label="確かめ方">{value(acceptance)}</MetadataListItem>
      <MetadataListItem label="届く形">{value([deliverableForm])}</MetadataListItem>
    </MetadataList>
  );
}

/** `isLead`: the question, or what is asked permission for, is the card's strongest text. Nothing is folded. */
export function AskBody({ t, isLead = false }: { t: Task; isLead?: boolean }) {
  const a = openAsk(t)!;
  const size = isLead ? "lg" : undefined;
  if (a.kind === "question") {
    const q = questionOf(a);
    return (
      <Sec title={`${a.agent} の質問(そのまま表示)${!isLead && q.doing ? ` · ${q.doing}` : ""}`}>
        {q.header ? <Text weight="semibold">{q.header}</Text> : null}
        <Text display="block" size={size} weight={isLead ? "semibold" : undefined}><span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><LinkedText text={q.q} /></span></Text>
      </Sec>
    );
  }
  const p = permissionOf(a);
  return (
    <Sec title={`${a.agent} の許可の依頼(そのまま表示)${!isLead && p.doing ? ` · ${p.doing}` : ""}`}>
      <Text display="block" size={size} weight="semibold">{p.what}</Text>
      <Card padding={2}><Text type="code"><span style={{ display: "block", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{p.cmd}</span></Text></Card>
      {p.why ? <Text color="secondary">理由: {p.why}</Text> : null}
    </Sec>
  );
}

/** What the agent waits on you for, as the strongest card: the same one in the Inbox and in the task's view. */
export function AskCard({ t }: { t: Task }) {
  const open = openAsk(t)!;
  const doing = open.kind === "question" ? questionOf(open).doing : permissionOf(open).doing;
  return (
    <Card variant="blue" padding={3} {...({ "data-testid": "decision" } as object)}>
      <VStack gap={2}>
        <Text type="supporting" color="secondary">{`${agentOf(t)} が作業の途中で、あなたの判断を 1 つ待っています${doing ? `(${doing})` : ""}`}</Text>
        <AskBody t={t} isLead />
      </VStack>
    </Card>
  );
}

function Body({ t }: { t: Task }) {
  const k = kindOf(t);
  const events = S.events.get(t.id) ?? [];
  const def = t.definition ? <Sec key="d" title="output の定義"><DefinitionList t={t} /></Sec> : null;
  const out = t.output ? <Sec key="o" title="output(届く形のまま)"><OutputCard t={t} /></Sec> : null;
  const prem = t.premises.length ? <Sec key="p" title="agent が置いた前提"><VStack gap={0.5}>{t.premises.map((p, i) => <Text key={i}>・{p}</Text>)}</VStack></Sec> : null;
  // An open ask is the card at the top of the task.
  const parts = k === "ask" ? [def, prem] : k === "rev" ? [out, def, prem] : [def, out, prem];
  return (
    <>
      {parts}
      <Sec title="このタスクの経緯">
        <VStack gap={2}>
          {historyLines(events).map(({ e, text, head }) => (
            <VStack key={e.id} gap={0.5} {...({ "data-testid": "history-line" } as object)}>
              <Text type="supporting" color="secondary">{mdhm(e.createdAt)} · {who(e)}{head ? ` · ${head}` : ""}</Text>
              {e.type === "comment" && e.actor.kind === "agent" ? (
                <Card variant="muted" padding={2}><Markdown density="compact">{text}</Markdown></Card>
              ) : (
                <Text weight={e.actor.kind === "human" ? "medium" : "normal"} textWrap="pretty">
                  <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text}</span>
                </Text>
              )}
            </VStack>
          ))}
          {t.runs.length ? <Text type="supporting" color="secondary">実行 {t.runs.length} 回({[...new Set(t.runs.map((r) => r.agent))].join("・")})の細部は畳んでいます</Text> : null}
        </VStack>
      </Sec>
    </>
  );
}

/** For tasks that do not wait on you: tell the agent something, stop it, archive. */
function Instruct({ t, scope }: { t: Task; scope: string }) {
  const draft = useInstructionDraft(scope);
  const say = () => {
    const body = draft.value.trim();
    if (!body) return toast("指示を書いてください");
    return draft.submit(() => send(t.id, body, agentOf(t)));
  };
  return (
    <VStack gap={2}>
      <WithClip t={t}>
        <TextArea
          label="指示"
          isLabelHidden
          rows={2}
          placeholder={`${agentOf(t)} に指示する(作業中でも割り込める)`}
          value={draft.value}
          onChange={draft.update}
          {...({ onKeyDown: (e: KeyboardEvent) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), void say()) } as object)}
        />
      </WithClip>
      <HStack gap={1} vAlign="center">
        <Button variant="primary" size="sm" label="指示を送る" onClick={() => void say()} endContent={<SubmitHint />} {...({ "data-testid": "say" } as object)} />
        {t.lease ? <Button size="sm" label="止める" onClick={() => void stop(t)} /> : null}
        <Button size="sm" label="アーカイブ" onClick={() => void act(t, "archive")} endContent={<Kbd keys="x" />} />
      </HStack>
    </VStack>
  );
}

export function Detail({ t, onClose, onGoto, withLater = false }: { t: Task; onClose?: () => void; onGoto: (id: string) => void; withLater?: boolean }) {
  openDetail = onGoto;
  const k = kindOf(t);
  const a = openAsk(t);
  const src = t.attachments[0];
  const head = k
    ? { ask: a?.kind === "permission" ? "この依頼の背景" : "この質問の背景", rev: t.output ? "この output を外に出してよいか" : "output はありません。このまま完了にしてよいか", def: "この output の定義で進めてよいか" }[k]
    : t.landing ? "承認済み。送信中" : t.heldByHand ? "In Progress(手で置いた。agent は起こさない)" : HEAD[colOf(t)]!;
  const instructionScope = JSON.stringify([t.id, t.stateChangedAt, t.lease?.runId]);
  const dock = k ? (
    <VStack gap={2}><ActionBar key={t.id} t={t} withLater={withLater} /></VStack>
  ) : ["doing", "todo", "backlog", "define"].includes(colOf(t)) ? (
    <Instruct key={instructionScope} t={t} scope={instructionScope} />
  ) : null;
  return (
    <FileDrop t={t} fill>
    <Layout
      height="fill"
      {...({ "data-testid": "detail" } as object)}
      content={
        <LayoutContent padding={4}>
          <VStack gap={4}>
            <HStack hAlign="between" vAlign="center">
              <HStack gap={2} vAlign="center">
                {k ? <KindBadge k={k} /> : null}
                <Text type="supporting" color="secondary">{t.identifier}{t.project ? ` · ${t.project}` : ""}</Text>
              </HStack>
              {onClose ? <IconButton variant="ghost" size="sm" label="閉じる" icon={<Icon icon={XMarkIcon} size="sm" />} onClick={onClose} /> : null}
            </HStack>
            <Heading level={2}>{t.title}</Heading>
            {k === "ask" ? <AskCard t={t} /> : null}
            <Props t={t} />
            {t.description ? <Text textWrap="pretty"><LinkedText text={t.description} /></Text> : null}
            <Card variant="muted" padding={3}>
              <VStack gap={1}>
                <Text type="supporting" color="secondary">根拠(元の発言)</Text>
                {src ? (
                  <Link href={safeUrl(src.url)} target="_blank" rel="noopener" {...({ "data-testid": "source" } as object)}>{src.title || src.url}</Link>
                ) : (
                  <Badge variant="warning" label="根拠の URL がありません" />
                )}
                {src?.quote ? <Text color="secondary">「{src.quote}」</Text> : null}
              </VStack>
            </Card>
            <Attachments t={t} />
            {t.state.name === "In Progress" && !a && t.lease ? <Text color="secondary">{agentOf(t)} が作業中 · 確保 残り {leaseLeftMin(t)} 分</Text> : null}
            <Divider />
            <Text weight="semibold">{head}</Text>
            <Body t={t} />
          </VStack>
        </LayoutContent>
      }
      footer={dock ? <LayoutFooter hasDivider>{dock}</LayoutFooter> : undefined}
    />
    </FileDrop>
  );
}
