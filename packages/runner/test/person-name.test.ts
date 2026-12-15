// The person's name is one setting (tools.json `intake.person`): every prompt that needs it takes it from there.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner, jobsFor } from "../src/index.ts";
import { promptFor, SOURCES } from "../src/intake-sources.ts";
import { createReplyHandler } from "../src/slack-replies.ts";
import { mkProject, world } from "./support.ts";

const PERSON = { name: "架空花子(hanako.kaku)", email: "hanako.kaku@example.com", aliases: ["架空", "はなこ"] };

describe("the person's name comes from intake.person", () => {
  it("reaches the Slack intake even with no source intake turned on", () => {
    const jobs = jobsFor({ slackIntake: { enabled: true, userId: "U1" }, intake: { person: PERSON } });
    expect(jobs.slackIntake).toMatchObject({ person: PERSON });
  });

  it("is told to the judge of replies to the agent's Slack messages", async () => {
    const w = await world();
    const stateDir = `${w.fakes.root}/state`;
    const t = await w.todo();
    mkdirSync(join(stateDir, "slack"), { recursive: true });
    writeFileSync(join(stateDir, "slack", "sent.jsonl"), `${JSON.stringify({ taskId: t.id, channel: "D9", linkChannel: "D9", threadTs: null, ts: "1795586000.000100", link: null, at: w.clock.now.toISOString(), text: "x" })}\n`);
    w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", result: '{"objection": false, "reason": "ok"}' }) });

    await createReplyHandler({ store: w.store, env: w.fakes.env, stateDir, person: PERSON })([
      { url: "https://example.slack.com/archives/D9/p1795586200000200", channel: "D9", ts: "1795586200.000200", threadTs: null, text: "了解です", user: "USATO" },
    ]);

    expect(w.fakes.calls("claude")[0]!.args.at(-1)).toContain("架空花子 / 架空 / はなこ");
  });

  it("gives the meeting-notes examples the person's own name", () => {
    const prompt = promptFor(SOURCES.gemini, { person: PERSON, since: "2026-11-26T00:00:00Z", now: "2026-11-27T00:00:00Z", skip: [], gathered: null }, "");
    expect(prompt).toContain("架空花子");
    expect(prompt).toContain("架空さん");
    expect(prompt).not.toContain("山田");
  });

  it("is put into the scheduling procedure, which asks the agent to look it up when unset", async () => {
    async function procedure(person?: typeof PERSON) {
      const w = await world();
      mkProject(w.home, "src", "legal-app");
      await w.todo({ delegate: "claude-code", labels: ["kind=schedule"] });
      const stateDir = `${w.fakes.root}/state`;
      await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir, person, now: () => w.clock.now }).tick();
      return readFileSync(join(stateDir, "launch", readdirSync(join(stateDir, "launch"))[0]!), "utf8");
    }
    expect(await procedure(PERSON)).toContain("架空花子");
    const unset = await procedure();
    expect(unset).toContain("本人の名前");
    expect(unset).not.toContain("架空");
  });
});
