// A line to the Chief of Staff from the screen gets its quick answer from the server at once, without waiting for the
// runner's next look (docs/quick-answer-routing.md). What the quick answer hands on waits for the runner, with the
// model you picked.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { waitForWake } from "@swarm-board/cli";
import { makeApp } from "./support.ts";

let t: Awaited<ReturnType<typeof makeApp>>;
const dirs: string[] = [];
afterEach(async () => {
  await t.cleanup();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A `claude` on PATH that writes down the model of each call and prints `result` as `claude -p --output-format json` would. */
function fakeClaude(result: string) {
  const dir = mkdtempSync(join(tmpdir(), "sb-claude-"));
  dirs.push(dir);
  mkdirSync(join(dir, "bin"));
  const log = join(dir, "calls");
  const out = JSON.stringify({ type: "result", session_id: "s-1", result });
  const model = `prev=; for a in "$@"; do [ "$prev" = --model ] && echo "--model $a" >> '${log}'; prev="$a"; done`;
  writeFileSync(join(dir, "bin/claude"), `#!/bin/sh\n${model}\ncat <<'EOF'\n${out}\nEOF\n`);
  chmodSync(join(dir, "bin/claude"), 0o755);
  return {
    env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: dir },
    stateDir: join(dir, "state"),
    calls: () => {
      try {
        return readFileSync(log, "utf8").trim().split("\n");
      } catch {
        return [];
      }
    },
  };
}

async function until<T>(get: () => Promise<T> | T, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = await get();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  return get();
}

describe("quick answers from the server", () => {
  it("answers a simple question from the screen at once, with the light model", async () => {
    const claude = fakeClaude(JSON.stringify({ answer: "EX-1 は Todo です。" }));
    t = await makeApp({ env: claude.env, stateDir: claude.stateDir });
    const org = await t.store.createOrg({ key: "EX", name: "Example" });

    const res = await t.call("POST", "/api/messages", { org: "EX", to: "chief-of-staff", body: "EX-1 は?", model: "自動" });

    expect(res.status).toBe(202);
    const lines = await until(() => t.store.listOrgMessages(org.id, { author: "chief-of-staff" }), (l) => l.length > 0);
    expect(lines.map((m) => m.body)).toEqual([expect.stringContaining("EX-1 は Todo です。")]);
    expect(claude.calls()).toEqual(["--model claude-haiku-5-5"]);
  });

  it("wakes the runner once the line is taken, so what is handed on does not wait for its next look", async () => {
    const claude = fakeClaude(JSON.stringify({ escalate: true }));
    t = await makeApp({ env: claude.env, stateDir: claude.stateDir });
    await t.store.createOrg({ key: "EX", name: "Example" });
    const woken = waitForWake(claude.stateDir, 5_000);

    await t.call("POST", "/api/messages", { org: "EX", to: "chief-of-staff", body: "EX-1 を承認して" });

    expect(await woken).toBe(true);
  });

  it("leaves what it hands on to the runner, with the model you picked", async () => {
    const claude = fakeClaude(JSON.stringify({ escalate: true }));
    t = await makeApp({ env: claude.env, stateDir: claude.stateDir });
    await t.store.createOrg({ key: "EX", name: "Example" });

    await t.call("POST", "/api/messages", { org: "EX", to: "chief-of-staff", body: "EX-1 を承認して" });
    const queue = join(claude.stateDir, "chief-of-staff", "pane", "EX", "queue");
    const queued = await until(() => {
      try {
        return readdirSync(queue);
      } catch {
        return [];
      }
    }, (q) => q.length > 0);

    expect(queued).toHaveLength(1);
    expect(claude.calls()).toHaveLength(1);

    await t.call("POST", "/api/messages", { org: "EX", to: "chief-of-staff", body: "EX-2 も?", model: "Opus 5.5" });
    const both = await until(() => readdirSync(queue), (q) => q.length > 1);
    const picked = both.map((f) => JSON.parse(readFileSync(join(queue, f), "utf8")) as { model: string | null; text: string });
    expect(picked.find((p) => p.text === "EX-2 も?")?.model).toBe("opus");
    expect(claude.calls()).toHaveLength(1);
  });
});
