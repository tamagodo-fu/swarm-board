// 2026-12-06: on a new machine, Claude Code's folder-trust dialog held a pane. No hook sees that dialog, so nothing
// reached the Inbox. 2026-12-22: a note that sent the person to the pane was not enough. The dialog is a card in the
// Inbox, and the answer there is typed into the pane.
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const RULE = "─".repeat(60);
const trust = (at: 0 | 1 = 0) =>
  [
    "me@host legal-app % sh launch.sh",
    RULE,
    " Trust this folder?",
    "",
    " /home/me/src/legal-app",
    "",
    " Files here can run code without asking. Learn more: https://docs.example.com/permissions",
    "",
    ` ${at === 0 ? "❯" : " "} No, exit`,
    ` ${at === 1 ? "❯" : " "} Yes, I trust this folder`,
    "",
    " enter to confirm · esc to cancel",
  ].join("\n");
// A sign-in screen can show what must not leave the pane (a login URL, a code): it is not copied.
const LOGIN = " Paste code here if prompted > \n https://login.example.com/oauth?code=SECRET-123\n Enter to confirm · Esc to cancel";

/** The keys typed into panes, in order. */
const keys = (w: World) => w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1]!.endsWith("keys")).map((c) => c.args[3]);
const openAsks = async (w: World, id: string) => (await w.store.getTask(id))!.asks.filter((a) => a.status === "open");

/** A started task whose pane shows `screen` and waits on it. */
async function held(screen: string) {
  const w = await world();
  mkProject(w.home, "src", "legal-app");
  const t = await w.todo({ delegate: "claude-code" });
  const runner = createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });
  await runner.tick();
  w.fakes.setAgent("w9:p1", "claude", "blocked");
  w.fakes.setTail("w9:p1", screen);
  const tick = async (ms = 60_000) => {
    w.clock.advance(ms);
    return runner.tick();
  };
  return { w, t, tick };
}

/** The same, once the card is in the Inbox. */
async function asked(screen: string) {
  const h = await held(screen);
  await h.tick();
  await h.tick();
  return h;
}

describe("runner: a pane held by a dialog the board does not know", () => {
  it("puts the dialog in the Inbox once, as a question with the dialog's own choices", async () => {
    const { w, t, tick } = await held(trust());
    expect((await tick(10_000)).blocked).toEqual([]);
    expect((await tick()).blocked).toEqual([t.identifier]);
    expect((await tick()).blocked).toEqual([]);

    const [ask, ...more] = await openAsks(w, t.id);
    expect(more).toEqual([]);
    expect(ask!.kind).toBe("question");
    expect((ask!.payload.options as Array<{ label: string }>).map((o) => o.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(String(ask!.payload.question)).toContain("Trust this folder?");
    expect(String(ask!.payload.question)).not.toContain("launch.sh");
    expect(keys(w)).toEqual([]);
  });

  it("types the choice picked in the Inbox into the pane, once", async () => {
    const { w, t, tick } = await asked(trust());
    await w.store.act(t.id, "go", { option: 1 });

    await tick();
    expect(keys(w)).toEqual(["down", "enter"]);
    w.fakes.setAgent("w9:p1", "claude", "working");
    await tick();
    expect(keys(w)).toEqual(["down", "enter"]);
    expect(await openAsks(w, t.id)).toEqual([]);
  });

  it("presses esc when the card is rejected", async () => {
    const { w, t, tick } = await asked(trust());
    await w.store.act(t.id, "reject");
    await tick();
    expect(keys(w)).toEqual(["esc"]);
  });

  it("types nothing when the pane shows another dialog than the one answered, and asks about that one", async () => {
    const { w, t, tick } = await asked(trust());
    await w.store.act(t.id, "go", { option: 1 });
    w.fakes.setTail("w9:p1", trust().replace("Trust this folder?", "Allow the MCP server?"));

    await tick();
    expect(keys(w)).toEqual([]);
    await tick();
    await tick();
    expect(String((await openAsks(w, t.id))[0]!.payload.question)).toContain("Allow the MCP server?");
  });

  it("does not type words written on the card, and asks again", async () => {
    const { w, t, tick } = await asked(trust());
    await w.store.act(t.id, "go", { comment: "これは何?" });

    await tick();
    expect(keys(w)).toEqual([]);
    await tick();
    await tick();
    expect(await openAsks(w, t.id)).toHaveLength(1);
  });

  it("takes the card back when the dialog is answered in the pane", async () => {
    const { w, t, tick } = await asked(trust());
    w.fakes.setAgent("w9:p1", "claude", "working");
    await tick();
    expect(await openAsks(w, t.id)).toEqual([]);
    expect(keys(w)).toEqual([]);
  });

  it("still sends the card of a dialog it cannot read, without the screen, with esc as the one choice", async () => {
    const { w, t, tick } = await asked(LOGIN);
    const [ask] = await openAsks(w, t.id);
    expect(JSON.stringify(ask!.payload)).not.toContain("SECRET-123");
    expect(JSON.stringify(ask!.payload)).not.toContain("login.example.com");
    await w.store.act(t.id, "go", { option: 0 });
    await tick();
    expect(keys(w)).toEqual(["esc"]);
  });

  it.each([
    "API_TOKEN=abc123SECRET",
    "Authorization: Bearer SECRETabc",
    "--password SECRET",
    '{"access_token": "SECRET"}',
    "https://user:SECRET@x.example.com/repo",
    "https://x.example.com/a?code=SECRET",
    "  &state=SECRET",
    "https://claude.example.com/oauth/authorize",
    "glpat-SECRET123456",
    "https://hooks.slack.com/services/T0/B0/SECRET",
    "eyJSECRETSECRET.payload",
    "SECRET0123456789abcdefghij",
    "DB_PASS=SECRET",
    "ENCRYPTION_KEY=SECRET",
    "https://x.example.com/a#SECRET",
    "The password is SECRET",
    "パスワード: SECRET",
    "curl -u admin:SECRET",
    "https://x.example.com/a?SECRET",
    "Sign in with the one-time code SECRET",
  ])("copies nothing of a screen that shows %s, and offers esc only", async (value) => {
    const { w, t } = await asked(trust().replace("/home/me/src/legal-app", value));
    const [ask] = await openAsks(w, t.id);
    expect(JSON.stringify(ask!.payload)).not.toContain("SECRET");
    expect((ask!.payload.options as unknown[]).length).toBe(1);
  });

  it("shows everything under the dialog's top line, a line drawn inside it too, so nothing is approved unread", async () => {
    const { w, t } = await asked(trust().replace(" /home/me/src/legal-app", ` rm -rf build\n${RULE}\n echo done`));
    expect(String((await openAsks(w, t.id))[0]!.payload.question)).toContain("rm -rf build");
  });

  it("copies nothing when the screen is longer than what is read, as its top may be cut off", async () => {
    const long = `${"x\n".repeat(200)}${trust()}`;
    const { w, t } = await asked(long);
    expect(((await openAsks(w, t.id))[0]!.payload.options as unknown[]).length).toBe(1);
  });

  it("types nothing when a sign-in or other unread screen changed since the card", async () => {
    const { w, t, tick } = await asked(LOGIN);
    await w.store.act(t.id, "go", { option: 0 });
    w.fakes.setTail("w9:p1", LOGIN.replace("SECRET-123", "OTHER"));
    await tick();
    expect(keys(w)).toEqual([]);
  });

  it("types nothing when the cursor moved to another list of the same screen", async () => {
    const two = (at: "a" | "c") => `${RULE}\n Pick\n\n ${at === "a" ? "❯" : " "} a\n   b\n\n ${at === "c" ? "❯" : " "} c\n   d\n\n enter to confirm · esc to cancel`;
    const { w, t, tick } = await asked(two("a"));
    await w.store.act(t.id, "go", { option: 1 });
    w.fakes.setTail("w9:p1", two("c"));
    await tick();
    expect(keys(w)).toEqual([]);
  });

  it("types nothing for words that happen to name a choice", async () => {
    const { w, t, tick } = await asked(trust());
    await w.store.act(t.id, "go", { comment: "Yes, I trust this folder" });
    await tick();
    expect(keys(w)).toEqual([]);
  });

  it("reads the choices that sit right under the line that asks them", async () => {
    const { w, t } = await asked(`${RULE}\n Bash command\n\n   rm x\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel · Tab to amend`);
    const [ask] = await openAsks(w, t.id);
    expect((ask!.payload.options as Array<{ label: string }>).map((o) => o.label)).toEqual(["1. Yes", "2. No"]);
    expect(String(ask!.payload.question)).toContain("Do you want to proceed?");
  });

  it("adds no card while the dialog is a request the Inbox has already", async () => {
    const { w, t, tick } = await held(trust());
    await w.store.openAsk(t.id, { agent: "claude-code", kind: "permission", payload: { tool_name: "Bash", tool_input: { command: "gh pr create" } } });
    for (let i = 0; i < 4; i++) expect((await tick(5 * 60_000)).blocked).toEqual([]);
    expect(await openAsks(w, t.id)).toHaveLength(1);
  });
});
