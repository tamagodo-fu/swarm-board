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
    expect(await bodies(w, t.id)).toContain("関所: just-do と判断して承認を飛ばした。理由: 領収書の束を申請するだけで、判断が要らない");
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
    expect(await bodies(w, t.id)).toContain("根拠の添付が無いので define");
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
    expect(await bodies(w, t.id)).toContain("メールから来たタスクなので define");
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
    expect(await bodies(w, t.id)).toContain("本人が Triage に戻したので define");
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
});
