// `sb init`: the first org of a new user, in a temp orgs folder and an in-memory ledger.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteStore, type Store } from "@swarm-board/core";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/index.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function world(opts: { bins?: string[]; env?: Record<string, string>; nodeVersion?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sb-init-"));
  const store: Store = await openSqliteStore(":memory:");
  cleanup.push(() => store.close(), () => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const name of opts.bins ?? ["herdr", "claude"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\n");
    chmodSync(join(bin, name), 0o755);
  }
  const orgs = join(root, "orgs");
  const env = { PATH: bin, SWARM_BOARD_DB: join(root, "board.db"), ...opts.env };
  async function sb(argv: string[], answers?: string[]) {
    let stdout = "";
    let stderr = "";
    const questions: string[] = [];
    const io: CliIo = {
      store,
      env,
      stdout: (s) => (stdout += s),
      stderr: (s) => (stderr += s),
      readStdin: async () => "",
      nodeVersion: opts.nodeVersion ?? "22.18.0",
      ...(answers ? { ask: async (q: string) => (questions.push(q), answers.shift() ?? "") } : {}),
    };
    const code = await runCli(["init", ...argv, "--orgs-dir", orgs], io);
    return { code, stdout, stderr, questions };
  }
  const tools = (key = "acme") => JSON.parse(readFileSync(join(orgs, key, "tools.json"), "utf8"));
  return { root, orgs, store, sb, tools, env };
}

const YES = ["--yes", "--key", "ACME", "--name", "Acme Inc"];

describe("sb init --yes", () => {
  it("writes the org folder from the flags and creates the org in the ledger", async () => {
    const w = await world();
    const r = await w.sb([...YES, "--internal-domain", "example.com,example.jp", "--project-root", "~/work", "--agent", "claude-code", "--agent", "codex"]);

    expect(r.code, r.stderr).toBe(0);
    expect(w.tools()).toEqual({ internalDomains: ["example.com", "example.jp"], projectRoots: ["~/work"], runner: { agents: ["claude-code", "codex"] }, delivery: { afterApproval: "draft" } });
    expect(readFileSync(join(w.orgs, "acme", "instructions.md"), "utf8")).toContain("Acme Inc");
    expect(readdirSync(join(w.orgs, "acme", "context"))).toEqual([]);
    expect(await w.store.getOrg("ACME")).toMatchObject({ name: "Acme Inc" });
  });

  it("defaults to no internal domain (and says what that means), ~/src and claude-code", async () => {
    const w = await world();
    const r = await w.sb(["--yes", "--key", "ACME"]);

    expect(w.tools()).toEqual({ internalDomains: [], projectRoots: ["~/src"], runner: { agents: ["claude-code"] }, delivery: { afterApproval: "draft" } });
    expect((await w.store.getOrg("ACME"))!.name).toBe("ACME");
    expect(r.stdout).toContain("本人のメールのドメイン");
  });

  it("prints what to do next without writing to any shell config", async () => {
    const w = await world();
    const { stdout } = await w.sb(YES);

    expect(stdout).toContain(`export SWARM_BOARD_DB='${w.env.SWARM_BOARD_DB}'`);
    expect(stdout).toContain(`export SWARM_BOARD_ORGS_DIR='${w.orgs}'`);
    expect(stdout).toMatch(/export SWARM_BOARD_AGENT_GUIDE='.*\/\.agents\/skills\/swarm-board-work\/SKILL\.md'/);
    expect(stdout).toContain("@swarm-board/web build");
    expect(stdout).toContain("packages/server/src/main.ts");
    expect(stdout).toMatch(/packages\/runner\/bin\/sb-runner\.ts' --org ACME/);
    for (const s of ["slackIntake", "intake", "docs/slack-app-setup.md", "docs/intake-sources.md"]) expect(stdout).toContain(s);
  });

  it("does not print the Postgres URL", async () => {
    const w = await world({ env: { SWARM_BOARD_DATABASE_URL: "postgres://u:secret@db/board" } });
    const { stdout } = await w.sb(YES);
    expect(stdout).toContain("SWARM_BOARD_DATABASE_URL");
    expect(stdout).not.toContain("secret");
    expect(stdout).not.toContain("export SWARM_BOARD_DB=");
  });

  it("stops the second time and changes nothing; --force overwrites the two files and keeps context/", async () => {
    const w = await world();
    await w.sb(YES);
    writeFileSync(join(w.orgs, "acme", "tools.json"), '{"mine":true}');
    writeFileSync(join(w.orgs, "acme", "context", "glossary.md"), "keep");

    const again = await w.sb(YES);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("--force");
    expect(w.tools()).toEqual({ mine: true });

    const forced = await w.sb([...YES, "--force", "--project-root", "~/work"]);
    expect(forced.code, forced.stderr).toBe(0);
    expect(w.tools().projectRoots).toEqual(["~/work"]);
    expect(readFileSync(join(w.orgs, "acme", "context", "glossary.md"), "utf8")).toBe("keep");
    expect((await w.store.listOrgs()).map((o) => o.key)).toEqual(["ACME"]);
  });

  it("goes on without creating an org whose key the ledger already has", async () => {
    const w = await world();
    await w.store.createOrg({ key: "ACME", name: "Before" });
    const r = await w.sb(YES);
    expect(r.code, r.stderr).toBe(0);
    expect((await w.store.getOrg("ACME"))!.name).toBe("Before");
    expect(existsSync(join(w.orgs, "acme", "tools.json"))).toBe(true);
  });

  it.each([
    [["--yes"], "--key"],
    [["--yes", "--key", "../x"], "key"],
    [["--yes", "--key", "ACME", "--agent", "cursor"], "cursor"],
    [["--key", "ACME"], "--yes"],
  ])("refuses %j and creates nothing", async (argv, says) => {
    const w = await world();
    const r = await w.sb(argv);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(says);
    expect(existsSync(w.orgs)).toBe(false);
    expect(await w.store.listOrgs()).toEqual([]);
  });

  it("is a human operation", async () => {
    const w = await world({ env: { SWARM_BOARD_AGENT: "claude-code" } });
    expect((await w.sb(YES)).code).toBe(1);
    expect(existsSync(w.orgs)).toBe(false);
  });
});

describe("sb init: prerequisites", () => {
  it("lists every missing one with its reason and goes on", async () => {
    const w = await world({ bins: ["gh"], env: { ANTHROPIC_API_KEY: "sk-test-value" } });
    const r = await w.sb(YES);

    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/足りない[\s\S]*herdr.*pane/);
    expect(r.stdout).toMatch(/足りない[\s\S]*claude.*Chief of Staff/);
    expect(r.stdout).toMatch(/足りない[\s\S]*ANTHROPIC_API_KEY.*起動しません/);
    expect(r.stdout).toContain("gh: 使える");
    expect(r.stdout).not.toContain("codex: 使える");
    expect(r.stdout).not.toContain("sk-test-value");
  });

  it("says nothing is missing when all is there", async () => {
    const w = await world({ bins: ["herdr", "claude", "codex", "cursor-agent", "gh"] });
    const r = await w.sb(YES);
    expect(r.stdout).not.toContain("足りない");
    for (const s of ["codex", "cursor-agent", "gh"]) expect(r.stdout).toContain(`${s}: 使える`);
  });

  it.each(["22.17.1", "20.19.0"])("stops on Node %s, creating nothing", async (nodeVersion) => {
    const w = await world({ nodeVersion });
    const r = await w.sb(YES);
    expect(r.code).toBe(1);
    expect(r.stdout + r.stderr).toContain("22.18");
    expect(existsSync(w.orgs)).toBe(false);
    expect(await w.store.listOrgs()).toEqual([]);
  });
});

describe("sb init: interactive", () => {
  it("asks for key, name, agents, internal domains and project roots", async () => {
    const w = await world({ bins: ["herdr", "claude", "codex"] });
    const r = await w.sb([], ["ACME", "Acme Inc", "claude-code, codex", "example.com", ""]);

    expect(r.code, r.stderr).toBe(0);
    expect(r.questions).toHaveLength(5);
    expect(r.questions[2]).toContain("claude-code, codex");
    expect(r.questions[2]).not.toContain("grok");
    expect(r.questions[3]).toContain("本人のメールのドメイン");
    expect(r.questions[4]).toContain("~/src");
    expect(w.tools()).toEqual({ internalDomains: ["example.com"], projectRoots: ["~/src"], runner: { agents: ["claude-code", "codex"] }, delivery: { afterApproval: "draft" } });
  });

  it("asks only what the flags left open, and takes the defaults on an empty answer", async () => {
    const w = await world();
    const r = await w.sb(["--key", "ACME", "--internal-domain", "example.com"], ["", "", ""]);

    expect(r.code, r.stderr).toBe(0);
    expect(r.questions).toHaveLength(3);
    expect(w.tools()).toEqual({ internalDomains: ["example.com"], projectRoots: ["~/src"], runner: { agents: ["claude-code"] }, delivery: { afterApproval: "draft" } });
    expect((await w.store.getOrg("ACME"))!.name).toBe("ACME");
  });

  it("stops right after the key when the folder is already there", async () => {
    const w = await world();
    await w.sb(YES);
    const r = await w.sb([], ["ACME", "x", "", "", ""]);
    expect(r.code).toBe(1);
    expect(r.questions).toHaveLength(1);
  });
});
