import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { handoverLines } from "../src/handover-prompt.ts";
import { resumePrompt } from "../src/resume-prompt.ts";
import { recordRunOutputs } from "../src/run-outputs.ts";
import { launchScripts, mkProject, world, type World } from "./support.ts";

function runnerFor(w: World) {
  return createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });
}

/** Writes a Claude Code transcript the way Claude Code keeps it: ~/.claude/projects/<dir>/<session>.jsonl. */
function transcript(w: World, sessionId: string, lines: unknown[]) {
  const dir = join(w.home, ".claude", "projects", "-Users-me-src-legal-app");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}
const say = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const tool = () => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: {} }] } });

const agentComments = async (w: World, id: string) =>
  (await w.store.listEvents(id)).filter((e) => e.type === "comment" && e.actor.kind === "agent").map((e) => ({ by: e.actor.name, body: e.body }));

describe("a run that ends without submitting leaves its last words on the task", () => {
  it("records the last thing the agent said in its session when the run expires, once", async () => {
    const w = await world();
    const t = await w.todo();
    const claim = await w.store.claimTask(t.id, { agent: "claude-code", sessionId: "00000000-0000-4000-8000-000000000001" });
    transcript(w, "00000000-0000-4000-8000-000000000001", [say("途中経過"), say("A 社の契約は 3 条まで読んだ。4 条の解釈が未確定"), tool()]);
    w.clock.advance(11 * 60_000);
    await w.store.expireLeases(w.org.id);

    const home = join(w.home, ".claude", "projects");
    await recordRunOutputs(w.store, w.org.id, { claudeProjectsDir: home, now: w.clock.now });
    await recordRunOutputs(w.store, w.org.id, { claudeProjectsDir: home, now: w.clock.now });

    const got = await agentComments(w, t.id);
    expect(got).toHaveLength(1);
    expect(got[0]!.by).toBe("claude-code");
    expect(got[0]!.body).toContain(`run ${claim.run.id.slice(0, 8)}`);
    expect(got[0]!.body).toContain("期限切れ");
    expect(got[0]!.body).toContain("4 条の解釈が未確定");
    expect(got[0]!.body).not.toContain("途中経過");
  });

  it("records a stopped run as stopped", async () => {
    const w = await world();
    const t = await w.todo();
    await w.store.claimTask(t.id, { agent: "claude-code", sessionId: "00000000-0000-4000-8000-000000000002" });
    transcript(w, "00000000-0000-4000-8000-000000000002", [say("ここまでやった")]);
    await w.store.stop(t.id);

    await recordRunOutputs(w.store, w.org.id, { claudeProjectsDir: join(w.home, ".claude", "projects"), now: w.clock.now });

    expect((await agentComments(w, t.id))[0]!.body).toMatch(/停止[\s\S]*ここまでやった/);
  });

  it("does not record a submitted run again (submit already left it), nor a run without a transcript", async () => {
    const w = await world();
    const a = await w.todo();
    const b = await w.todo();
    await w.store.claimTask(a.id, { agent: "claude-code", sessionId: "00000000-0000-4000-8000-000000000003" });
    transcript(w, "00000000-0000-4000-8000-000000000003", [say("提出した")]);
    await w.store.submitForReview(a.id, "claude-code", { output: { body: "v1" } });
    await w.store.claimTask(b.id, { agent: "codex" });
    await w.store.stop(b.id);

    await recordRunOutputs(w.store, w.org.id, { claudeProjectsDir: join(w.home, ".claude", "projects"), now: w.clock.now });

    expect(await agentComments(w, a.id)).toEqual([]);
    expect(await agentComments(w, b.id)).toEqual([]);
  });

  it("the runner's tick records it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "codex", project: "nowhere" }); // not started by the runner (no project folder)
    await w.store.claimTask(t.id, { agent: "claude-code", sessionId: "00000000-0000-4000-8000-000000000004" });
    transcript(w, "00000000-0000-4000-8000-000000000004", [say("最後のことば")]);
    await w.store.stop(t.id);

    await runnerFor(w).tick();

    expect((await agentComments(w, t.id))[0]!.body).toContain("最後のことば");
  });
});

describe("the next agent gets the task's comments", () => {
  it("lists the person's and the agents' comments, newest first, in full", async () => {
    const w = await world();
    const t = await w.todo();
    await w.store.comment(t.id, "最初の指示");
    await w.store.comment(t.id, "最終出力(提出) · run 0123abcd\n\n## 結果\n- 一覧を作った", { kind: "agent", name: "codex" });
    await w.store.comment(t.id, "pane のモデル: opus"); // for the runner, not the agent
    await w.store.comment(t.id, "opus で起こした", { kind: "system", name: "runner" });

    const lines = handoverLines(await w.store.listEvents(t.id));

    const text = lines.join("\n");
    expect(text.indexOf("一覧を作った")).toBeLessThan(text.indexOf("最初の指示"));
    expect(text).toContain("codex");
    expect(text).toContain("## 結果\n  - 一覧を作った");
    expect(text).not.toContain("pane のモデル");
    expect(text).not.toContain("opus で起こした");
  });

  it("a resumed session gets what came from outside the task, marked as no instruction, and not its own comments", async () => {
    const w = await world();
    const t = await w.todo();
    await w.store.claimTask(t.id, { agent: "claude-code" });
    await w.store.comment(t.id, "自分の途中経過", { kind: "agent", name: "claude-code" });
    const task = (await w.store.getTask(t.id))!;
    const prompt = async () => resumePrompt({ task, events: await w.store.listEvents(t.id), since: "2026-01-01T00:00:00.000Z", files: [] });
    expect(await prompt()).not.toContain("not the human's instruction");

    await w.store.comment(t.id, "手順が 4 つに縮んだ", { kind: "agent", name: "codex (EX-7)" });
    await w.store.comment(t.id, "期限が延びた", { kind: "agent", name: "chief-of-staff" });

    const text = await prompt();
    expect(text).toContain("codex (EX-7)] 手順が 4 つに縮んだ");
    expect(text).toContain("chief-of-staff] 期限が延びた");
    expect(text).toContain("not the human's instruction");
    expect(text).not.toContain("自分の途中経過");
  });

  it("a restarted agent's first prompt has the earlier run's output and the person's comments", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "codex" });
    const runner = runnerFor(w);
    await runner.tick();
    await w.store.comment(t.id, "最終出力(提出) · run 0123abcd\n\n前の run の成果", { kind: "agent", name: "codex" });
    await w.store.submitForReview(t.id, "codex", { output: { body: "前の run の成果" } });
    await w.store.act(t.id, "reject", { comment: "対象が違う" });
    await w.store.comment(t.id, "対象が違う");

    await runner.tick();

    const prompt = launchScripts(w).at(-1)!;
    expect(prompt).toContain("前の run の成果");
    expect(prompt).toContain("対象が違う");
    // the decision and its comment say the same thing: the feedback lists it once
    expect(prompt.split("- 対象が違う").length - 1).toBe(1);
  });
});
