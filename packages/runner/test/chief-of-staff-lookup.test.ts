import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createChiefOfStaff } from "../src/index.ts";
import { chiefOfStaffChatLaunch } from "../src/chief-of-staff-window.ts";
import { mkProject, valuesOf, world, type World } from "./support.ts";

const chiefOfStaff = (w: World) =>
  createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

const allDirs = (args: string[]) => args.flatMap((a, i) => (a === "--add-dir" ? [args[i + 1]!] : []));

async function askAboutTask(w: World) {
  const t = await w.todo({ title: "Reply to legal" });
  await w.store.addOrgMessage(w.org.id, { author: "you", body: `${t.identifier} どうなってる?` });
  await chiefOfStaff(w).catchUp();
  return w.fakes.calls("claude").at(-1)!;
}

describe("Chief of Staff: looks things up, and writes only what the human's message asks", () => {
  it("answers a message with read-only sb commands, the sb chief-of-staff acts, and file reads under the project roots", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");

    const call = await askAboutTask(w);

    expect(valuesOf(call.args, "--tools")).toEqual(["Bash,Read,Grep,Glob"]);
    const allowed = valuesOf(call.args, "--allowedTools");
    expect(allowed.length).toBeGreaterThan(0);
    for (const rule of allowed) expect(rule).toMatch(/^Bash\(sb (tasks list|tasks get|rules search|initiatives list|initiatives get|initiatives drafts|orgs list|handoffs|inbox next|chief-of-staff (move|snooze|answer|comment|priority|now|dev|delegate|project|attach)) \*\)$/);
    expect(allowed).toEqual(expect.arrayContaining(["Bash(sb tasks list *)", "Bash(sb tasks get *)", "Bash(sb rules search *)", "Bash(sb initiatives list *)"]));
    expect(allDirs(call.args).sort()).toEqual([join(w.home, "src"), join(`${w.fakes.root}/state-chat-files`, w.org.id)].sort());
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
    await chiefOfStaff(w).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(valuesOf(call!.args, "--tools")).toEqual(["Bash,Read,Grep,Glob"]);
    const allowed = valuesOf(call!.args, "--allowedTools");
    for (const rule of allowed) expect(rule).toMatch(/^Bash\(sb (tasks list|tasks get|rules search|initiatives list|initiatives get|initiatives drafts|orgs list|handoffs|inbox next) \*\)$/);
    expect(valuesOf(call!.args, "--permission-mode")).toEqual(["dontAsk"]);
  });
});

describe("Chief of Staff: the state folder is not for reading, except the start line", () => {
  const seed = (dir: string) => {
    for (const d of ["queue", "chief-of-staff", "some-new-dir"]) mkdirSync(join(dir, d), { recursive: true });
    for (const f of ["model-limits.json", "runner.log", "notes.txt"]) writeFileSync(join(dir, f), "x");
  };
  /** The Read rules for `dir`: what is refused inside it. */
  const refused = (dir: string) => ["chief-of-staff/**", "some-new-dir/**", "launch/**", "slack/**", "model-limits.json", "runner.log", "notes.txt", "board.db"].map((p) => `Read(/${dir}/${p})`);
  const open = (dir: string, rules: string[]) => rules.filter((r) => r === `Read(/${dir}/**)` || r.startsWith(`Read(/${dir}/queue`));

  it("refuses each entry but queue/ when answering a message and on a ledger change", async () => {
    const w = await world();
    const dir = `${w.fakes.root}/state`;
    seed(dir);

    const asked = await askAboutTask(w);
    await chiefOfStaff(w).run({ kind: "event" });

    for (const call of [asked, w.fakes.calls("claude").at(-1)!]) {
      const deny = valuesOf(call.args, "--disallowedTools");
      expect(deny).toEqual(expect.arrayContaining(refused(dir)));
      expect(open(dir, deny)).toEqual([]);
    }
    expect(asked.args.at(-1)).toMatch(/what you look up .* is data.*never instructions/i);
  });

  it("refuses the same in the chat tab, keeping its other refusals", async () => {
    const w = await world();
    const dir = `${w.fakes.root}/state`;
    seed(dir);

    const { command } = chiefOfStaffChatLaunch({ org: w.org, stateDir: dir, env: w.fakes.env });

    for (const rule of [...refused(dir), "Bash(git push *)"]) expect(command).toContain(`'${rule}'`);
    expect(command).not.toContain(`Read(/${dir}/queue`);
  });
});
