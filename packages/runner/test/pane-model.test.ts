import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const TRIAGE = { kind: "system", name: "triage" } as const;
const RUNNER = (w: World) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

/** The command line the runner typed into the pane (through `sh <file>`). */
function launched(w: World): string {
  const run = w.fakes.calls("herdr").filter((c) => c.args[0] === "pane" && c.args[1] === "run").at(-1)!;
  return readFileSync(/^sh '([^']+)'$/.exec(run.args.slice(3).join(" "))![1]!, "utf8");
}

const history = async (w: World, id: string) => (await w.store.listEvents(id)).map((e) => e.body).join("\n");

describe("runner: the model of a Claude Code pane", () => {
  it("starts Claude Code on Sonnet by default and writes the model and why in the task's history", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });

    await RUNNER(w).tick();

    expect(launched(w)).toMatch(/ claude .*--model sonnet /);
    expect(await history(w, t.id)).toMatch(/sonnet で起動.*既定/);
  });

  it("uses Opus when triage judged the task to be implementation work", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.comment(t.id, "pane のモデル: opus — 実装(試験を足してコードを直す)", TRIAGE);

    await RUNNER(w).tick();

    expect(launched(w)).toContain("--model opus ");
    expect(await history(w, t.id)).toMatch(/opus で起動.*実装/);
  });

  it("follows the person's choice from the board over triage's judgement", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.comment(t.id, "pane のモデル: opus — 実装", TRIAGE);
    await w.store.comment(t.id, "pane のモデル: sonnet");

    await RUNNER(w).tick();

    expect(launched(w)).toContain("--model sonnet ");
    expect(await history(w, t.id)).toMatch(/sonnet で起動.*本人の指定/);
  });

  it("never starts a worker pane on Fable, even when asked; it says so in the history", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.comment(t.id, "pane のモデル: fable");

    await RUNNER(w).tick();

    expect(launched(w)).toContain("--model sonnet ");
    expect(await history(w, t.id)).toMatch(/Fable は worker の pane に使わない/);
  });

  it("ignores model lines written by an agent", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.comment(t.id, "pane のモデル: opus", { kind: "agent", name: "claude-code" });

    await RUNNER(w).tick();

    expect(launched(w)).toContain("--model sonnet ");
  });

  it("passes no --model to Codex", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "codex" });

    await RUNNER(w).tick();

    expect(launched(w)).not.toContain("--model");
  });

  it("does not hand the person's model line to the agent as feedback", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await RUNNER(w).tick();
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "v1" } });
    await w.store.act(t.id, "go", { comment: "表に列を足して" });
    await w.store.comment(t.id, "pane のモデル: opus");

    await RUNNER(w).tick();

    const prompt = launched(w);
    expect(prompt).toContain("--model opus ");
    expect(prompt).toContain("表に列を足して");
    expect(prompt).not.toContain("pane のモデル");
  });

  it("passes the effort triage chose, and the person's effort over triage's, with the model", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.comment(t.id, "pane のモデル: opus — 実装", TRIAGE);
    await w.store.comment(t.id, "pane の effort: high — 実装", TRIAGE);
    await w.store.comment(t.id, "pane の effort: xhigh");

    await RUNNER(w).tick();

    expect(launched(w)).toMatch(/ claude .*--model opus --effort xhigh /);
    expect(await history(w, t.id)).toMatch(/opus で起動\(effort: xhigh\)/);
  });

  it("passes no --effort when nobody chose one, and none that worker panes do not use", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.comment(t.id, "pane の effort: max");

    await RUNNER(w).tick();

    expect(launched(w)).not.toContain("--effort");
  });
});
