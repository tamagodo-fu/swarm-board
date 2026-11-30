import { describe, expect, it } from "vitest";
import { readConfig, wireBolt, type BoltLike } from "../src/index.ts";
import { button, ME, setup, STRANGER } from "./support.ts";

/** A fake Bolt app: records the listeners and lets the test deliver Socket Mode payloads to them. */
function fakeBolt() {
  const actions: Array<{ id: RegExp | string; fn: (a: any) => Promise<void> }> = [];
  const views: Array<{ id: RegExp | string; fn: (a: any) => Promise<void> }> = [];
  const events: Array<{ name: string; fn: (a: any) => Promise<void> }> = [];
  const other: string[] = [];
  const app: BoltLike = {
    action: (id, fn) => void actions.push({ id, fn }),
    view: (id, fn) => void views.push({ id, fn }),
    event: (name, fn) => void events.push({ name, fn }),
  };
  const matches = (id: RegExp | string, s: string) => (typeof id === "string" ? id === s : id.test(s));
  return {
    app,
    other,
    async click(user: string, b: { action_id: string; value: string }) {
      let acked = 0;
      for (const l of actions.filter((l) => matches(l.id, b.action_id)))
        await l.fn({ ack: async () => void acked++, body: { user: { id: user }, trigger_id: "t-1" }, action: { type: "button", ...b } });
      return acked;
    },
    /** A `message` event as Socket Mode delivers it for the bot's DM (`message.im`). */
    async message(event: Record<string, unknown>) {
      for (const l of events.filter((l) => l.name === "message")) await l.fn({ event: { type: "message", channel: `D-${ME}`, channel_type: "im", ts: "99.000", ...event } });
    },
    async submit(user: string, privateMetadata: string, comment: string) {
      let acked = 0;
      for (const l of views.filter((l) => matches(l.id, "sb_comment")))
        await l.fn({
          ack: async () => void acked++,
          body: { user: { id: user } },
          view: { callback_id: "sb_comment", private_metadata: privateMetadata, state: { values: { comment: { text: { type: "plain_text_input", value: comment } } } } },
        });
      return acked;
    },
  };
}

describe("Socket Mode wiring", () => {
  it("acks a button and passes it to the inbox", async () => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    const bolt = fakeBolt();
    wireBolt(bolt.app, inbox, () => {});

    const acked = await bolt.click(ME, button(slack.posted[0]!.blocks, "sb_archive"));

    expect(acked).toBe(1);
    expect((await store.getTask("EX-1"))!.state.name).toBe("Canceled");
  });

  it("acks a stranger's click but changes nothing", async () => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    const bolt = fakeBolt();
    wireBolt(bolt.app, inbox, () => {});

    expect(await bolt.click(STRANGER, button(slack.posted[0]!.blocks, "sb_archive"))).toBe(1);
    expect((await store.getTask("EX-1"))!.state.name).toBe("Triage");
  });

  it("passes the modal's comment to the inbox", async () => {
    const { inbox, slack, store, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    const bolt = fakeBolt();
    wireBolt(bolt.app, inbox, () => {});
    await bolt.click(ME, button(slack.posted[0]!.blocks, "sb_reject_comment"));

    expect(await bolt.submit(ME, String(slack.views[0]!.view.private_metadata), "対象が違う")).toBe(1);

    const events = await store.listEvents((await store.getTask("EX-1"))!.id);
    expect(events.some((e) => e.body.includes("対象が違う"))).toBe(true);
    // the reason stays on the task as your comment, too
    expect(events.filter((e) => e.type === "comment").map((e) => [e.actor.kind, e.body])).toEqual([["human", "対象が違う"]]);
  });

  it("passes the owner's DM text to the inbox", async () => {
    const { inbox, slack, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    const bolt = fakeBolt();
    wireBolt(bolt.app, inbox, () => {});

    await bolt.message({ user: ME, text: "もっと短く" });

    expect(slack.posted.at(-1)!.text).toContain("Chief of Staff に送りました: 「もっと短く」");
  });

  it.each([
    ["the bot's own post", { bot_id: "B1", text: "EX-1 …" }],
    ["an edit", { subtype: "message_changed", message: { user: ME, text: "x" } }],
    ["a deletion", { subtype: "message_deleted" }],
    ["a text outside the DM", { user: ME, text: "x", channel: "C1", channel_type: "channel" }],
  ])("ignores %s", async (_, event) => {
    const { inbox, slack, store, org, triage } = await setup();
    await triage("Aさんへの返信");
    await inbox.sync();
    const bolt = fakeBolt();
    wireBolt(bolt.app, inbox, () => {});

    await bolt.message(event);

    expect(slack.posted).toHaveLength(1);
    expect(await store.listOrgMessages(org.id)).toHaveLength(0);
  });

  it("logs every button, text and modal it receives, one line each", async () => {
    const { inbox, slack, triage } = await setup();
    await triage("Aさんへの返信");
    await triage("Bさんへの返信");
    await inbox.sync();
    const logs: string[] = [];
    const bolt = fakeBolt();
    wireBolt(bolt.app, inbox, (m) => logs.push(m));

    await bolt.click(ME, button(slack.posted[0]!.blocks, "sb_go_comment"));
    await bolt.submit(ME, String(slack.views[0]!.view.private_metadata), "対象が違う");
    await bolt.message({ user: ME, text: "後で" });

    expect(logs.filter((l) => l.startsWith("received ")).map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual([
      "received action",
      "received comment",
      "received text",
    ]);
    expect(logs.every((l) => !l.includes("\n"))).toBe(true);
  });

  it("logs a failure instead of crashing the bot", async () => {
    const logs: string[] = [];
    const bolt = fakeBolt();
    const broken = { handleAction: async () => Promise.reject(new Error("db gone")), handleSubmit: async () => {}, handleMessage: async () => {} };
    wireBolt(bolt.app, broken, (m) => logs.push(m));

    expect(await bolt.click(ME, { action_id: "sb_go", value: "x" })).toBe(1);
    expect(logs.join("\n")).toContain("db gone");
  });
});

describe("configuration", () => {
  const ok = { SLACK_APP_TOKEN: "xapp-1-a", SLACK_BOT_TOKEN: "xoxb-1-b", SWARM_BOARD_SLACK_USER: "U0OWNER", SWARM_BOARD_SLACK_ORG: "EX" };

  it("reads the tokens and the owner from the environment", () => {
    const c = readConfig({ ...ok, HOME: "/home/me" });
    expect(c.appToken).toBe("xapp-1-a");
    expect(c.botToken).toBe("xoxb-1-b");
    expect(c.user).toBe("U0OWNER");
    expect(c.org).toBe("EX");
  });

  it.each(["SLACK_APP_TOKEN", "SLACK_BOT_TOKEN", "SWARM_BOARD_SLACK_USER", "SWARM_BOARD_SLACK_ORG"])("refuses to start without %s", (name) => {
    const env: Record<string, string> = { ...ok };
    delete env[name];
    expect(() => readConfig(env)).toThrow(name);
  });

  it("refuses tokens of the wrong kind", () => {
    expect(() => readConfig({ ...ok, SLACK_APP_TOKEN: "xoxb-1-b" })).toThrow("SLACK_APP_TOKEN");
    expect(() => readConfig({ ...ok, SLACK_BOT_TOKEN: "xoxp-user" })).toThrow("SLACK_BOT_TOKEN");
    expect(() => readConfig({ ...ok, SWARM_BOARD_SLACK_USER: "C0CHANNEL" })).toThrow("SWARM_BOARD_SLACK_USER");
  });
});
