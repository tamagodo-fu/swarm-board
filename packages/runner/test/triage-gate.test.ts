// The gate in triage: a task that only needs doing ("just-do") skips the person's approval and goes to Todo;
// one that needs the person to define it ("define") waits in Triage. The person's own moves win.
import { describe, expect, it } from "vitest";
import { createRunner, createTriage } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const DRAFT = { outcome: "経費精算の申請が出ている", agentChecks: ["申請番号がある"], humanChecks: [], deliverableForm: "申請番号のメモ" };
const SOURCE = [{ url: "https://example.slack.com/archives/C1/p1795585675259709", title: "Slack" }];

function judges(w: World, title: string, verdict: Record<string, unknown>) {
  w.fakes.reply("claude", "-p", {
    contains: title,
    stdout: JSON.stringify({ type: "result", session_id: "t-1", result: JSON.stringify({ definition: DRAFT, priority: 3, reason: "チーム内", ...verdict }) }),
  });
}

const triageFor = (w: World) => createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state` }).draft();
const bodies = async (w: World, id: string) => (await w.store.listEvents(id)).map((e) => e.body).join("\n");

describe("triage gate: just-do or define", () => {
  it("sends a just-do task to Todo without the person's approval, says why, and the runner starts it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.store.createTask(w.org.id, { title: "経費精算を出す", project: "legal-app", attachments: SOURCE });
    judges(w, "経費精算", { route: "just-do", routeReason: "領収書の束を申請するだけで、判断が要らない" });

    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
    expect(await bodies(w, t.id)).toMatch(/just-do.*領収書の束を申請するだけで、判断が要らない/);
    expect(await w.store.inboxQueue(w.org.id)).toEqual([]);

    const report = await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, agents: ["claude-code"] }).tick();
    expect(report.started.map((s) => s.task)).toEqual([t.identifier]);
  });

  it("leaves a define task in Triage for the person", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "来期の採用方針を決める", attachments: SOURCE });
    judges(w, "採用方針", { route: "define", routeReason: "方針は本人が決める" });

    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
    expect((await w.store.inboxQueue(w.org.id)).map((i) => i.task.id)).toEqual([t.id]);
  });

  it("treats an unclear answer as define", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "あいまいな依頼", attachments: SOURCE });
    judges(w, "あいまい", {});

    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
  });

  it("keeps a just-do task without a source attachment in Triage (no automatic go without a source), and says so", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "添付の無い雑務" });
    judges(w, "添付の無い", { route: "just-do", routeReason: "やるだけ" });

    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
    expect(await bodies(w, t.id)).toMatch(/添付.*define/);
  });

  it("keeps a task that came from mail in Triage: mail can come from outside the company and steer the agent", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, {
      title: "請求書の再送依頼に対応",
      description: "🔍 検知元: Gmail / 2026-11-22\n🔗 source: https://mail.google.com/mail/u/0/#inbox/FMfcgzQXJ123456",
      attachments: [{ url: "https://mail.google.com/mail/u/0/#inbox/FMfcgzQXJ123456", title: "Gmail" }],
    });
    judges(w, "請求書の再送", { route: "just-do", routeReason: "再送するだけ" });

    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
    expect(await bodies(w, t.id)).toMatch(/メール.*define/);
  });

  it("keeps a chore that came from mail in Triage too: the person sees it once before an agent acts on it", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, {
      title: "共有ドライブへのアクセス権リクエストに対応",
      description: "🔍 検知元: Gmail / 2026-11-22\n🔗 source: https://mail.google.com/mail/u/0/#inbox/FMfcgzQXJ654321",
      attachments: [{ url: "https://mail.google.com/mail/u/0/#inbox/FMfcgzQXJ654321", title: "Gmail" }],
    });
    judges(w, "アクセス権リクエスト", { size: "batch", batchKind: "共有の承認" });

    await triageFor(w);

    expect((await w.store.getTask(t.id))!).toMatchObject({ state: { name: "Triage" }, labels: ["chore:共有の承認"] });
    expect(await bodies(w, t.id)).toMatch(/メール.*define/);
  });

  it("does not skip the person for a chore they took back to Triage", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "戻される承認", attachments: SOURCE });
    judges(w, "戻される承認", { size: "batch", batchKind: "申請の承認" });
    await triageFor(w);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");

    await w.store.undo(w.org.id);
    await w.store.act(t.id, "reject", { comment: "これは自分でやる" });
    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
  });

  it("does not skip the person for a task they took back to Triage (undo), even when judged just-do again", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "取り消される雑務", attachments: SOURCE });
    judges(w, "取り消される", { route: "just-do", routeReason: "やるだけ" });
    await triageFor(w);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");

    await w.store.undo(w.org.id);
    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
    await w.store.act(t.id, "reject", { comment: "定義を書き直して" });
    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
    expect(await bodies(w, t.id)).toMatch(/Triage に戻した.*define/);
  });

  it("does not skip the person for a task they restored from the archive to Triage", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "戻される雑務", attachments: SOURCE });
    judges(w, "戻される", { route: "just-do", routeReason: "やるだけ" });
    await triageFor(w);
    await w.store.move(t.id, "Canceled");
    await w.store.move(t.id, "Triage");
    await w.store.act(t.id, "reject");

    await triageFor(w);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Triage");
  });

  it("waits for the person on an explore task like define, labels it kind=explore and says why", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "来期の組織の方針を考える", attachments: SOURCE });
    judges(w, "組織の方針", { route: "explore", routeReason: "本人がまだ論点を決めていない" });

    await triageFor(w);

    const after = (await w.store.getTask(t.id))!;
    expect(after.state.name).toBe("Triage");
    expect(after.labels).toContain("kind=explore");
    expect(await bodies(w, t.id)).toMatch(/pane のモデル: fable — explore/);
    expect(await bodies(w, t.id)).toMatch(/explore.*本人がまだ論点を決めていない/);
    expect((await w.store.inboxQueue(w.org.id)).map((i) => i.task.id)).toEqual([t.id]);
  });

  it("does not label the task an explore settled into (a child of a kind=explore task) as explore again", async () => {
    const w = await world();
    const parent = await w.store.createTask(w.org.id, { title: "方針の探索", labels: ["kind=explore"], attachments: SOURCE });
    const child = await w.store.createTask(w.org.id, { title: "固まった方針の資料を作る", parentId: parent.id, attachments: SOURCE });
    judges(w, "固まった方針", { route: "explore", routeReason: "論点が多い" });

    await triageFor(w);

    expect((await w.store.getTask(child.id))!.labels).not.toContain("kind=explore");
  });
});
