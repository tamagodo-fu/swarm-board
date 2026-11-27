import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSourceIntake, type SourceName } from "../src/index.ts";
import { world, type World } from "./support.ts";

const MAIL = "https://mail.google.com/mail/u/0/#inbox/1a211dc0d2f8ec65";
const USAGE = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 5, cache_read_input_tokens: 1000 };
const MIN = 60_000;
const HOUR = 60 * MIN;

const todo = (more: object = {}) => ({
  id: "1a211dc0d2f8ec65", url: MAIL, status: "action", title: "羽田さんに会社訪問の候補日を返す", quote: "候補日をいただけますか", kind: "schedule", ...more,
});

/** The fake claude answers the reading call that contains `marker` with these items. */
function replies(w: World, marker: string, items: unknown[], more: object = {}) {
  w.fakes.reply("claude", "-p", {
    contains: marker,
    stdout: JSON.stringify({ type: "result", result: JSON.stringify({ ok: true, items, ...more }), usage: USAGE, total_cost_usd: 0.01 }),
  });
}

function intakeFor(w: World, source: SourceName, more: object = {}) {
  const alerts: string[] = [];
  const stateDir = `${w.fakes.root}/state`;
  const intake = createSourceIntake({
    store: w.store, org: "EX", env: w.fakes.env, stateDir, source, project: "hub", model: "sonnet",
    person: { name: "本人", email: "me@example.com", github: "me-gh" }, githubRepo: "acme/hub",
    now: () => w.clock.now, onAlert: (m) => alerts.push(m), ...more,
  });
  const tasks = () => w.store.listTasks(w.org.id, { includeCanceled: true });
  const prompts = () => w.fakes.calls("claude").map((c) => c.args.at(-1)!);
  return { intake, alerts, tasks, prompts, stateDir };
}

describe("intake from Gmail", () => {
  it("files a mail that needs the person as a Triage task with the source line, link and quote", async () => {
    const w = await world();
    replies(w, "search_threads", [todo()]);
    const { intake, tasks } = intakeFor(w, "gmail");

    expect(await intake.tick()).toMatchObject({ source: "gmail", items: 1, filed: 1, resolved: 0 });

    const [t] = await tasks();
    expect(t).toMatchObject({ title: "羽田さんに会社訪問の候補日を返す", state: { name: "Triage" }, labels: ["kind=schedule"], project: "hub" });
    expect(t!.description).toMatch(/^🔍 検知元: Gmail \/ /);
    expect(t!.description).toContain(`🔗 source: ${MAIL}`);
    expect(t!.description).toContain("💬 根拠: 候補日をいただけますか");
    expect(t!.attachments).toEqual([{ url: MAIL, title: "Gmail", quote: "候補日をいただけますか" }]);
  });

  it("does not file a mail some task already points at, whatever folder its link names", async () => {
    const w = await world();
    const old = await w.store.createTask(w.org.id, { title: "夜の検知が起票した件", description: "🔗 source: https://mail.google.com/mail/u/0/#all/1a211dc0d2f8ec65" });
    await w.store.act(old.id, "archive");
    replies(w, "search_threads", [todo()]);
    const { intake, tasks } = intakeFor(w, "gmail");

    expect(await intake.tick()).toMatchObject({ items: 1, filed: 0 });

    expect(await tasks()).toHaveLength(1);
  });

  it("does not count or file a thread an earlier run handled", async () => {
    const w = await world();
    replies(w, "search_threads", [todo({ status: "none" })]);
    const { intake, tasks } = intakeFor(w, "gmail");
    await intake.tick();

    w.clock.advance(HOUR);
    replies(w, "search_threads", [todo()]);
    expect(await intake.tick()).toMatchObject({ items: 0, filed: 0 });
    expect(await tasks()).toEqual([]);
  });

  it("does not move the watermark on a failed run", async () => {
    const w = await world();
    replies(w, "search_files", []);
    const { intake, alerts, prompts } = intakeFor(w, "drive");
    await intake.tick();
    const firstAt = w.clock.now.toISOString();

    w.clock.advance(24 * HOUR);
    w.fakes.reply("claude", "-p", { contains: "search_files", stdout: JSON.stringify({ type: "result", result: '{"ok":false,"error":"drive down","items":[]}' }) });
    expect(await intake.tick()).toBeNull();
    expect(alerts.join("\n")).toContain("drive down");

    w.clock.advance(24 * HOUR);
    replies(w, "search_files", []);
    await intake.tick();
    expect(prompts()[2]).toContain(firstAt);
  });

  it("runs Gmail every hour and Calendar once a day, unless tools.json says otherwise", async () => {
    const w = await world();
    replies(w, "search_threads", []);
    replies(w, "list_events", []);
    const gmail = intakeFor(w, "gmail").intake;
    const daily = intakeFor(w, "calendar").intake;
    const fast = intakeFor(w, "drive", { everyMs: HOUR }).intake;
    replies(w, "search_files", []);

    for (let i = 0; i < 24; i++) {
      await Promise.all([gmail.tick(), daily.tick(), fast.tick()]);
      w.clock.advance(HOUR);
    }

    const calls = w.fakes.calls("claude").map((c) => c.args.join(" "));
    expect(calls.filter((c) => c.includes("search_threads"))).toHaveLength(24);
    expect(calls.filter((c) => c.includes("list_events"))).toHaveLength(1);
    expect(calls.filter((c) => c.includes("search_files"))).toHaveLength(24);
  });
});

describe("intake from Drive", () => {
  it("reads only Docs' text, judges a big or other file by its name, and does not fail the run over one file it cannot read", async () => {
    const w = await world();
    replies(w, "search_files", [{ id: "1Wg7Cr", url: "https://docs.google.com/spreadsheets/d/1Wg7Cr", status: "none", title: "", quote: "読めず: 大きすぎる" }]);
    const { intake, prompts } = intakeFor(w, "drive");

    expect(await intake.tick()).toMatchObject({ items: 1, filed: 0 });

    const p = prompts()[0]!;
    expect(p).toContain("read_doc");
    expect(p).toMatch(/読めない.*none/);
    expect(p).not.toContain("If any search or read failed");
    expect(p).toContain("Gemini によるメモ");
  });
});

describe("intake from the Gemini notes of meetings", () => {
  const DOC = "https://docs.google.com/document/d/1notesAAA/edit";
  const item = (more: object = {}) => ({
    id: "1notesAAA", url: DOC, status: "action", title: "見積もりの比較表を佐藤さんに送る", quote: "山田 太郎: 見積もりの比較表を佐藤さんに送る", kind: null, attended: true, ...more,
  });
  const me = { name: "山田太郎(taro.yamada)", email: "taro.yamada@example.com", aliases: ["山田", "Yamada"] };

  it("files each action item of the person in a notes Doc, with the Doc's link and the line", async () => {
    const w = await world();
    replies(w, "Gemini によるメモ", [item(), item({ title: "来週の議題を決める", quote: "[Taro Yamada] 来週の議題を決める" })]);
    const { intake, tasks } = intakeFor(w, "gemini", { person: me });

    expect(await intake.tick()).toMatchObject({ source: "gemini", items: 2, filed: 2 });

    const filed = await tasks();
    expect(filed.map((t) => t.title).sort()).toEqual(["来週の議題を決める", "見積もりの比較表を佐藤さんに送る"]);
    expect(filed[0]!.description).toMatch(/^🔍 検知元: Gemini メモ \/ /);
    expect(filed[0]!.description).toContain(`🔗 source: ${DOC}`);
    expect(filed.map((t) => t.attachments[0]!.quote).sort()).toEqual(["[Taro Yamada] 来週の議題を決める", "山田 太郎: 見積もりの比較表を佐藤さんに送る"]);
  });

  it("does not file someone else's item, or the person's item in a meeting the person did not attend", async () => {
    const w = await world();
    replies(w, "Gemini によるメモ", [
      item({ title: "佐藤さんが見積もりを出す", quote: "佐藤 花子: 見積もりを出す" }),
      item({ id: "1notesBBB", url: "https://docs.google.com/document/d/1notesBBB/edit", attended: false }),
    ]);
    const { intake, tasks } = intakeFor(w, "gemini", { person: me });

    expect(await intake.tick()).toMatchObject({ items: 2, filed: 0 });
    expect(await tasks()).toEqual([]);
  });

  it("does not read a notes Doc again, and names the ones it read in the next prompt", async () => {
    const w = await world();
    replies(w, "Gemini によるメモ", [item()]);
    const { intake, tasks, prompts } = intakeFor(w, "gemini", { person: me });
    await intake.tick();

    w.clock.advance(HOUR);
    replies(w, "Gemini によるメモ", [item({ title: "別の言い方で同じ件", quote: "山田: 比較表" })]);
    expect(await intake.tick()).toMatchObject({ items: 0, filed: 0 });
    expect(await tasks()).toHaveLength(1);
    expect(prompts()[1]).toContain("1notesAAA");
  });
});

describe("marking what was read", () => {
  it("labels every thread it judged read-by-claude, in a second call that may only label", async () => {
    const w = await world();
    replies(w, "search_threads", [todo(), todo({ id: "1a2100000000beef", url: null, status: "none" })]);
    w.fakes.reply("claude", "-p", { contains: "label_thread", stdout: JSON.stringify({ type: "result", result: '{"ok":true}' }) });
    const { intake, alerts } = intakeFor(w, "gmail");

    await intake.tick();

    const [, label] = w.fakes.calls("claude");
    const allowed = label!.args[label!.args.indexOf("--allowedTools") + 1]!.split(",");
    expect(allowed.map((t) => t.replace("mcp__claude_ai_Gmail__", "")).sort()).toEqual(["create_label", "label_thread", "list_labels"]);
    expect(label!.args.at(-1)).toContain("read-by-claude");
    expect(label!.args.at(-1)).toContain('"1a211dc0d2f8ec65","1a2100000000beef"');
    expect(alerts).toEqual([]);
  });

  it("does not call claude to label when nothing was read, and only alerts when labeling fails", async () => {
    const w = await world();
    replies(w, "search_threads", []);
    const { intake } = intakeFor(w, "gmail");
    await intake.tick();
    expect(w.fakes.calls("claude")).toHaveLength(1);

    w.clock.advance(HOUR);
    replies(w, "search_threads", [todo()]);
    w.fakes.reply("claude", "-p", { contains: "label_thread", exitCode: 1 });
    const second = intakeFor(w, "gmail");
    expect(await second.intake.tick()).toMatchObject({ filed: 1 });
    expect(second.alerts.join("\n")).toContain("read-by-claude");
  });
});

/** A fake executable `bin` on the fakes' PATH (same logging fake as claude). */
function fakeBin(w: World, bin: string) {
  copyFileSync(join(w.fakes.binDir, "claude"), join(w.fakes.binDir, bin));
}

describe("intake from GitHub", () => {
  const issue = (n: number) => ({ number: n, title: `issue ${n}`, url: `https://github.com/acme/hub/issues/${n}`, body: "対応お願いします" });

  function github(w: World, issues: unknown[]) {
    fakeBin(w, "gh");
    w.fakes.reply("gh", "auth token", { stdout: "gho_test\n" });
    w.fakes.reply("gh", "issue list", { stdout: JSON.stringify(issues) });
  }

  it("reads the person's open issues with gh, lets claude judge them without tools, and labels what it filed", async () => {
    const w = await world();
    github(w, [issue(7), issue(8)]);
    replies(w, "<issues>", [
      { id: 7, url: issue(7).url, status: "action", title: "issue 7 を直す", quote: "対応お願いします", kind: null },
      { id: 8, url: issue(8).url, status: "none" },
    ]);
    const { intake, tasks } = intakeFor(w, "github");

    expect(await intake.tick()).toMatchObject({ items: 2, filed: 1 });

    expect((await tasks()).map((t) => t.title)).toEqual(["issue 7 を直す"]);
    const gh = w.fakes.calls("gh").map((c) => c.args.join(" "));
    expect(gh).toEqual([
      "auth token --user me-gh",
      "issue list --repo acme/hub --state open --assignee @me --search -label:read-by-claude --json number,title,url,body",
      "issue edit 7 --repo acme/hub --add-label read-by-claude",
    ]);
    const judge = w.fakes.calls("claude")[0]!.args;
    expect(judge).toContain("--strict-mcp-config");
    expect(judge.at(-1)).toContain("issue 8");
  });

  it("labels only issue numbers gh returned in this run, whatever id the reply names", async () => {
    const w = await world();
    github(w, [issue(7)]);
    const filed = (id: unknown) => ({ id, url: issue(7).url, status: "action", title: `t ${String(id)}`, quote: "q", kind: null });
    replies(w, "<issues>", [filed("--add-assignee=evil"), filed(99), filed(7)]);
    const { intake } = intakeFor(w, "github");

    await intake.tick();

    const edits = w.fakes.calls("gh").filter((c) => c.args[1] === "edit").map((c) => c.args.join(" "));
    expect(edits).toEqual(["issue edit 7 --repo acme/hub --add-label read-by-claude"]);
  });

  it("does not call claude when every open issue was handled before", async () => {
    const w = await world();
    github(w, [issue(8)]);
    replies(w, "<issues>", [{ id: 8, url: issue(8).url, status: "none" }]);
    const { intake } = intakeFor(w, "github");
    await intake.tick();

    w.clock.advance(HOUR);
    expect(await intake.tick()).toMatchObject({ items: 0 });

    expect(w.fakes.calls("claude")).toHaveLength(1);
  });
});

describe("intake from Apple Notes", () => {
  it("reads the notes with the read-only script and files each open to-do once, without a link", async () => {
    const w = await world();
    fakeBin(w, "osascript");
    w.fakes.reply("osascript", "-e", { stdout: "=== 週次 | 2026年11月22日 ===\n- 予算表を更新する\n- 済: 議事録\n" });
    replies(w, "<notes>", [{ id: "週次", url: null, status: "action", title: "予算表を更新する", quote: "- 予算表を更新する", kind: null }]);
    const { intake, tasks } = intakeFor(w, "appleNotes");

    expect(await intake.tick()).toMatchObject({ filed: 1 });
    w.clock.advance(24 * HOUR);
    expect(await intake.tick()).toMatchObject({ filed: 0 });

    const [t] = await tasks();
    expect(t!.description).toContain("🔗 source: Apple Notes: 週次");
    expect(t!.attachments).toEqual([]);
    expect(w.fakes.calls("claude")[0]!.args.at(-1)).toContain("予算表を更新する");
    expect(w.fakes.calls("osascript")[0]!.args[1]).toContain("cutoff");
  });
});

describe("taking over from the old nightly job", () => {
  function legacy(w: World) {
    const dir = join(w.fakes.root, "old-job");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "state.json");
    const state = {
      calendar_last_run_iso: "2026-11-21T10:15:16Z",
      drive_last_run_iso: "2026-11-20T10:15:16Z",
      processed: { gmail_thread_ids: ["aaaaaaaaaaaa1"], calendar_event_ids: ["ev1"], calendar_event_ids_evaluated: ["ev2"] },
    };
    writeFileSync(file, JSON.stringify(state, null, 2));
    writeFileSync(join(dir, "gmail-labeled.json"), JSON.stringify({ labeled: ["aaaaaaaaaaaa2"] }));
    return { file, text: readFileSync(file, "utf8") };
  }

  it("reads the old watermark and handled ids once, keeps them in the runner's state, and leaves the old file as it was", async () => {
    const w = await world();
    const old = legacy(w);
    const ev = (id: string) => ({ id, url: `https://www.google.com/calendar/event?eid=${id}`, status: "action", title: `${id} の資料を用意する`, quote: "資料用意" });
    replies(w, "list_events", [ev("ev1"), ev("ev2"), ev("ev3")]);
    const { intake, tasks, prompts } = intakeFor(w, "calendar", { legacyStateFile: old.file });

    expect(await intake.tick()).toMatchObject({ items: 1, filed: 1 });

    expect((await tasks()).map((t) => t.title)).toEqual(["ev3 の資料を用意する"]);
    expect(prompts()[0]).toContain("ev1, ev2");
    expect(readFileSync(old.file, "utf8")).toBe(old.text);

    writeFileSync(old.file, "{}");
    w.clock.advance(24 * HOUR);
    replies(w, "list_events", [ev("ev1")]);
    expect(await intake.tick()).toMatchObject({ items: 0 });
  });

  it("starts from the old watermark", async () => {
    const w = await world();
    replies(w, "search_files", []);
    const { intake, prompts } = intakeFor(w, "drive", { legacyStateFile: legacy(w).file });

    await intake.tick();

    expect(prompts()[0]).toContain("modifiedTime > '2026-11-20T10:15:16Z'");
  });

  it("takes the Gmail threads the old job labeled as handled", async () => {
    const w = await world();
    const mail = (id: string) => todo({ id, url: `https://mail.google.com/mail/u/0/#inbox/${id}`, title: id });
    replies(w, "search_threads", [mail("aaaaaaaaaaaa1"), mail("aaaaaaaaaaaa2"), mail("aaaaaaaaaaaa3")]);
    const { intake, tasks } = intakeFor(w, "gmail", { legacyStateFile: legacy(w).file });

    await intake.tick();

    expect((await tasks()).map((t) => t.title)).toEqual(["aaaaaaaaaaaa3"]);
  });

  it("runs without the old file", async () => {
    const w = await world();
    replies(w, "search_threads", [todo()]);
    const { intake } = intakeFor(w, "gmail", { legacyStateFile: join(w.fakes.root, "missing.json") });

    expect(await intake.tick()).toMatchObject({ filed: 1 });
  });
});
