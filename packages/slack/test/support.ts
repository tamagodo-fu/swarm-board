import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteStore, type StoreOptions, type Store, type TaskInput } from "@swarm-board/core";
import { createSlackInbox, type SlackClient, type SlackInboxOptions } from "../src/index.ts";

export const ME = "U0OWNER";
export const STRANGER = "U0OTHER";

/** A fake Slack Web API that records every call. Nothing leaves the process. */
export function fakeSlack() {
  let n = 0;
  const posted: Array<{ channel: string; ts: string; text: string; blocks: unknown[] }> = [];
  const updated: Array<{ channel: string; ts: string; text: string; blocks: unknown[] }> = [];
  const opened: string[] = [];
  const views: Array<{ trigger_id: string; view: Record<string, unknown> }> = [];
  const client: SlackClient = {
    conversations: {
      open: async ({ users }) => {
        opened.push(users);
        return { channel: { id: `D-${users}` } };
      },
    },
    chat: {
      postMessage: async (a) => {
        const ts = `${++n}.000`;
        posted.push({ ...a, ts });
        return { ts, channel: a.channel };
      },
      update: async (a) => {
        updated.push(a);
        return {};
      },
    },
    views: {
      open: async (a) => {
        views.push(a);
        return {};
      },
    },
  };
  /** The latest state of every message (post, then its updates). */
  const latest = (ts: string) => [...updated].reverse().find((u) => u.ts === ts) ?? posted.find((p) => p.ts === ts);
  return { client, posted, updated, opened, views, latest };
}

/** Every `action_id` of the buttons in a message. */
export function actionIds(blocks: unknown[]): string[] {
  return JSON.stringify(blocks).match(/"action_id":"[^"]+"/g)?.map((s) => s.slice(13, -1)) ?? [];
}

/** The button with that action id (to replay its value as Slack would). */
export function button(blocks: unknown[], actionId: string): { action_id: string; value: string } {
  for (const b of blocks as Array<{ elements?: Array<{ action_id?: string; value?: string }> }>) {
    const el = b.elements?.find((e) => e.action_id === actionId);
    if (el) return { action_id: el.action_id!, value: el.value ?? "" };
  }
  throw new Error(`no button ${actionId}`);
}

export const DEF = { outcome: "返信が届いている", acceptance: ["相手が読める"], deliverableForm: "Slack の返信" };
export const SRC = [{ url: "https://example.com/thread", title: "元のスレッド" }];

export async function setup(extra: Partial<SlackInboxOptions> = {}, store_?: StoreOptions) {
  const store: Store = await openSqliteStore(":memory:", { ...(extra.now ? { now: extra.now } : {}), ...(store_ ?? {}) });
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const slack = fakeSlack();
  const stateDir = mkdtempSync(join(tmpdir(), "sb-slack-"));
  const logs: string[] = [];
  const inbox = createSlackInbox({ store, org: "EX", client: slack.client, user: ME, stateDir, webUrl: "http://127.0.0.1:4517", log: (m) => logs.push(m), ...extra });
  /** A Triage task with a drafted definition: it waits on you as a "definition" item. */
  const triage = (title: string, extra: Partial<TaskInput> = {}) =>
    store.createTask(org.id, { title, definition: DEF, attachments: SRC, ...extra });
  return { store, org, slack, stateDir, logs, inbox, triage };
}

/** A task an agent is working on (Todo → claimed). */
export async function working(store: Store, orgId: string, title: string, extra: Partial<TaskInput> = {}) {
  const t = await store.createTask(orgId, { title, definition: DEF, attachments: SRC, initiative: "kr/1", state: "Todo", ...extra });
  await store.claimTask(t.id, { agent: "claude-code" });
  return t;
}
