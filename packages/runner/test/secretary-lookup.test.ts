import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSecretary } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

const secretary = (w: World) =>
  createSecretary({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

/** Values that follow `flag` in argv, up to the next flag. */
function valuesOf(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  if (i < 0) return [];
  const out: string[] = [];
  for (const a of args.slice(i + 1)) {
    if (a.startsWith("--")) break;
    out.push(a);
  }
  return out;
}

const allDirs = (args: string[]) => args.flatMap((a, i) => (a === "--add-dir" ? [args[i + 1]!] : []));

async function askAboutTask(w: World) {
  const t = await w.todo({ title: "Reply to legal" });
  await w.store.addOrgMessage(w.org.id, { author: "you", body: `${t.identifier} どうなってる?` });
  await secretary(w).catchUp();
  return w.fakes.calls("claude").at(-1)!;
}

describe("secretary: looks things up, and writes only what the human's message asks", () => {
  it("answers a message with read-only sb commands, the sb secretary acts, and file reads under the project roots", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");

    const call = await askAboutTask(w);

    expect(valuesOf(call.args, "--tools")).toEqual(["Bash,Read,Grep,Glob"]);
    const allowed = valuesOf(call.args, "--allowedTools");
    expect(allowed.length).toBeGreaterThan(0);
    for (const rule of allowed) expect(rule).toMatch(/^Bash\(sb (tasks list|tasks get|rules search|goals list|goals get|orgs list|handoffs|inbox next|secretary (move|comment|priority|now|dev)) \*\)$/);
    expect(allowed).toEqual(expect.arrayContaining(["Bash(sb tasks list *)", "Bash(sb tasks get *)", "Bash(sb rules search *)", "Bash(sb goals list *)"]));
    expect(allDirs(call.args).sort()).toEqual([join(w.home, "src")]);
    // What is not allowed is refused at once (no one answers a prompt in -p), and user settings' allow rules do not apply.
    expect(valuesOf(call.args, "--permission-mode")).toEqual(["dontAsk"]);
    expect(call.args).toContain("--restricted");
    expect(call.env.SWARM_BOARD_ORG).toBe("EX");
  });

  it("never gets write tools, the web or MCP", async () => {
    const w = await world();
    const call = await askAboutTask(w);

    const tools = valuesOf(call.args, "--tools").join(",").split(",");
    for (const t of ["Write", "Edit", "NotebookEdit", "WebFetch", "WebSearch", "Agent"]) expect(tools).not.toContain(t);
    expect(call.args).toContain("--strict-mcp-config");
    expect(call.args).not.toContain("--mcp-config");
    expect(call.args).not.toContain("--dangerously-skip-permissions");
    expect(call.args.join(" ")).not.toMatch(/sb (tasks (create|go|reject|archive|done|move|snooze|undo|model|redefine)|claim|submit|ask|heartbeat|orgs create)/);
  });

  it("keeps the same read-only lookups on a ledger change (the session it resumes used them), and no writes", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await secretary(w).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(valuesOf(call!.args, "--tools")).toEqual(["Bash,Read,Grep,Glob"]);
    const allowed = valuesOf(call!.args, "--allowedTools");
    for (const rule of allowed) expect(rule).toMatch(/^Bash\(sb (tasks list|tasks get|rules search|goals list|goals get|orgs list|handoffs|inbox next) \*\)$/);
    expect(valuesOf(call!.args, "--permission-mode")).toEqual(["dontAsk"]);
  });

  it("is told to look up the facts first, answer on the spot, and file a task only when work is needed", async () => {
    const w = await world();
    const call = await askAboutTask(w);
    const prompt = call.args.at(-1)!;

    expect(prompt).toMatch(/look it up/i);
    expect(prompt).toContain("sb tasks get");
    expect(prompt).toMatch(/never guess/i);
    expect(prompt).toMatch(/say you do not know/i);
    expect(prompt).toMatch(/new task only when .*work/i);
    expect(prompt).toMatch(/task identifier/i);
  });
});
