// The standalone skills (.agents/skills/swarm-board-define, -prioritize) and triage read one copy of the rules.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "@swarm-board/cli";
import { createTriage } from "../src/index.ts";
import { MAX_CHARS } from "../src/judgment-skill.ts";
import { world, type World } from "./support.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const DEF = { outcome: "整理されている", agentChecks: ["一覧がある"], humanChecks: [], deliverableForm: "メモ" };
const verdict = JSON.stringify({ size: "single", initiative: null, definition: DEF, priority: 3, work: "other", route: "just-do", routeReason: "r", reason: "r" });

async function sb(w: World, env: Record<string, string>, argv: string[]) {
  let out = "";
  let err = "";
  const code = await runCli(argv, { store: w.store, env: { SWARM_BOARD_ORG: "EX", ...env }, stdout: (s) => (out += s), stderr: (s) => (err += s), readStdin: async () => "" });
  expect(code, err).toBe(0);
  return out;
}

async function triaged(w: World, orgs: string | null) {
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", result: verdict }) });
  await createTriage({ store: w.store, org: "EX", env: { ...w.fakes.env, ...(orgs ? { SWARM_BOARD_ORGS_DIR: orgs } : {}) }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now }).draft();
  return w.fakes.calls("claude").at(-1)!.args.join(" ");
}

const file = (w: World, title = "wiki の整理") => w.store.createTask(w.org.id, { title, attachments: [{ url: "https://example.com/s", title: "s" }] });

describe("one copy of the rules for the skills and triage", () => {
  it.each(["template", "the org's own"])("triage's one prompt holds the very text the skills read (%s)", async (which) => {
    const w = await world();
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    if (which !== "template") {
      mkdirSync(join(orgs, "ex", "judgment"), { recursive: true });
      for (const name of ["definition", "priority"]) writeFileSync(join(orgs, "ex", "judgment", `${name}.md`), `---\nname: ${name}\n---\n\nOWN ${name} RULE\n`);
    }
    const read = JSON.parse(await sb(w, { SWARM_BOARD_ORGS_DIR: orgs }, ["judgment", "rules", "definition", "priority", "--json"])) as { rules: Array<{ body: string }> };
    await file(w);

    const prompt = await triaged(w, orgs);

    for (const { body } of read.rules) expect(prompt).toContain(body);
    if (which !== "template") expect(prompt).toContain("OWN definition RULE");
    expect(w.fakes.calls("claude")).toHaveLength(1);
  });

  it.each([
    ["swarm-board-define", "definition", "sb tasks define"],
    ["swarm-board-prioritize", "priority", "sb tasks priority"],
  ])("%s is a skill that reads the rules through sb and holds no copy of them", (skill, part, write) => {
    const text = readFileSync(join(ROOT, ".agents/skills", skill, "SKILL.md"), "utf8");
    expect(text).toMatch(new RegExp(`^---\\nname: ${skill}\\ndescription: .+\\n---\\n\\n`));
    expect(text).toContain(`sb judgment rules ${part}`);
    expect(text).toContain(write);
    const rules = readFileSync(join(ROOT, "agents/judgment", `${part}.md`), "utf8").split("\n").filter((l) => l.trim().startsWith("- "));
    expect(rules.filter((l) => text.includes(l.trim()))).toEqual([]);
    expect(existsSync(join(ROOT, ".claude/skills", skill, "SKILL.md"))).toBe(true);
    expect(rules.join("\n").length).toBeLessThan(MAX_CHARS);
  });
});

describe("what the skills write before triage looked", () => {
  it("does not let triage start an agent on a definition the person has not seen", async () => {
    const w = await world();
    const t = await file(w);
    await sb(w, {}, ["tasks", "define", t.identifier, "--outcome", "o", "--acceptance", "agent が確かめる: a", "--form", "f"]);

    await triaged(w, null);

    const after = (await w.store.getTask(t.id))!;
    expect(after.state.name).toBe("Triage");
    expect(after.definition!.outcome).toBe("o");
  });

  it("keeps the priority the skill set when triage drafts the definition later", async () => {
    const w = await world();
    const t = await file(w);
    await sb(w, {}, ["tasks", "priority", t.identifier, "1", "--reason", "本人の依頼"]);

    await triaged(w, null);

    expect((await w.store.getTask(t.id))!.priority).toBe(1);
  });
});
