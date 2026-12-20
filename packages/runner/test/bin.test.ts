import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { DEF, mkProject, world } from "./support.ts";

const BIN = join(import.meta.dirname, "..", "bin", "sb-runner.ts");

describe("sb-runner executable", () => {
  it("--once starts the org's Todo tasks and wakes the Chief of Staff", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    await w.store.createTask(w.org.id, { title: "Needs a definition", definition: t.definition });

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], {
      env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") },
    });

    expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
    expect(w.fakes.herdr().tabs.map((x) => x.label)).toEqual([t.identifier, "Chief of Staff"]);
    // The Chief of Staff is woken once (claude -p); the task's claude runs in its pane.
    expect(w.fakes.calls("claude").filter((c) => c.args[0] === "-p")).toHaveLength(1);
  });

  it("while it runs, a backup can be taken and sb restore refuses", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "claude-code" });
    const env = { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") };
    const sb = (...args: string[]) => promisify(execFile)(process.execPath, [join(import.meta.dirname, "../../cli/src/bin.ts"), ...args], { env });
    const runner = spawn(process.execPath, [BIN, "--org", "EX"], { env });
    const closed = new Promise((ok) => runner.on("close", ok));
    try {
      await new Promise((ok) => runner.stderr.once("data", ok)); // its first round
      const out = join(w.fakes.root, "out");
      await sb("backup", out);
      await expect(sb("restore", join(out, readdirSync(out)[0]!))).rejects.toMatchObject({ stderr: expect.stringContaining(`runner (pid ${runner.pid})`) });
    } finally {
      runner.kill("SIGKILL");
      await closed;
    }
  });

  it("runs with a tools.json that still has the removed oneonone key, saying once that it is ignored", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const orgs = join(w.fakes.root, "orgs");
    mkdirSync(join(orgs, "ex"), { recursive: true });
    writeFileSync(join(orgs, "ex", "tools.json"), JSON.stringify({ oneonone: { enabled: true, model: "sonnet" } }));

    const out = await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], {
      env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state"), SWARM_BOARD_ORGS_DIR: orgs },
    });

    expect(out.stderr.split("\n").filter((l) => l.includes("oneonone"))).toHaveLength(1);
    expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
  });

  it("alerts about a remote localTextModel in tools.json and still starts ordinary tasks", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ delegate: "claude-code" });
    const orgs = join(w.fakes.root, "orgs");
    const remoteModel = "https://models.example.com/example-model:4b";
    mkdirSync(join(orgs, "ex"), { recursive: true });
    writeFileSync(join(orgs, "ex", "tools.json"), JSON.stringify({ runner: { localTextModel: remoteModel } }));

    const out = await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], {
      env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state"), SWARM_BOARD_ORGS_DIR: orgs },
    });

    expect(out.stderr.split("\n").filter((line) => line.includes("[EX] ALERT") && line.includes("runner.localTextModel"))).toHaveLength(1);
    expect(out.stderr).not.toContain(remoteModel);
    expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
  });

  it.each([
    { model: "example-model:4b" },
    { model: "muse-glimmer:30b-mlx" },
    { model: "muse-glimmer-1.5:30b-nvfp4" },
    { model: "example-model:remote", remote: true },
    { model: "example-model:error", piError: true },
  ])("--once checks local provenance and completes $model through task-isolated Pi", async ({ model, remote, piError }) => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, {
      state: "Todo",
      title: "次の文章を要約して",
      description: "来週の定例会は水曜日に開催します。",
      definition: { outcome: "要約", acceptance: ["要点を含む"], deliverableForm: "テキスト" },
    });
    const orgs = join(w.fakes.root, "orgs");
    const summary = "来週の定例会は水曜日です。";
    const trace = join(w.fakes.root, "pi-trace.json");
    const glimmer = model.startsWith("muse-glimmer");
    mkdirSync(join(orgs, "ex"), { recursive: true });
    writeFileSync(join(orgs, "ex", "tools.json"), JSON.stringify({ runner: { localTextModel: model } }));
    writeFileSync(join(w.fakes.binDir, "ollama"), `#!/usr/bin/env node
const { createServer } = require("node:http");
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (JSON.parse(Buffer.concat(chunks)).model !== ${JSON.stringify(model)}) {
    response.writeHead(404).end();
    return;
  }
  if (request.url === "/api/show" && process.env.OLLAMA_NO_CLOUD === "1" &&
      process.env.OLLAMA_HOST === "127.0.0.1:0" && process.env.OLLAMA_CONTEXT_LENGTH === "8192") {
    response.end(JSON.stringify({ capabilities: ["completion"], remote_host: ${remote ? '"example.com"' : "undefined"} }));
  } else if (request.url === "/v1/chat/completions") {
    response.end(JSON.stringify({ content: ${JSON.stringify(summary)} }));
  } else {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1", () => console.error("Listening on 127.0.0.1:" + server.address().port));
`, { mode: 0o755 });
    const sdkDir = join(w.fakes.root, "pi-sdk");
    mkdirSync(join(sdkDir, "dist"), { recursive: true });
    writeFileSync(join(sdkDir, "package.json"), JSON.stringify({
      name: "@earendil-works/pi-coding-agent", version: "0.84.2", type: "module",
      bin: { pi: "dist/cli.js" }, exports: { ".": { import: "./dist/index.js" } },
    }));
    const pi = join(sdkDir, "dist", "cli.js");
    const cliTrace = join(w.fakes.root, "pi-cli-ran");
    writeFileSync(pi, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(cliTrace)}, "");
process.exitCode = 1;
`, { mode: 0o755 });
    symlinkSync(pi, join(w.fakes.binDir, "pi"));
    writeFileSync(join(sdkDir, "dist", "index.js"), `
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
export const SettingsManager = { inMemory: settings => settings };
export const SessionManager = { inMemory: cwd => ({ cwd }) };

export class ModelRuntime {
  static async create(options) {
    assert.equal(options.modelsPath, null);
    assert.equal(options.allowModelNetwork, false);
    assert.equal(options.refreshOnCreate, false);
    assert.deepEqual(await options.credentials.list(), []);
    return new ModelRuntime();
  }
  registerProvider(provider, config) {
    this.provider = provider;
    this.config = config;
  }
  getModel(provider, id) {
    assert.equal(provider, this.provider);
    return { provider, ...this.config.models.find(model => model.id === id) };
  }
}

export class DefaultResourceLoader {
  constructor(options) { this.options = options; }
  async reload() {
    for (const flag of ["noExtensions", "noSkills", "noContextFiles", "noPromptTemplates", "noThemes"]) {
      assert.equal(this.options[flag], true, flag);
    }
  }
}

export async function createAgentSession(options) {
  assert(!process.env.OPENAI_API_KEY && !process.env.HTTP_PROXY && !process.env.SWARM_BOARD_DB);
  assert.equal(process.env.PI_OFFLINE, "1");
  const dir = process.env.PI_CODING_AGENT_DIR;
  assert.equal(process.env.HOME, dir);
  assert.equal(options.sessionManager.cwd, dir);
  assert.equal(process.cwd(), dir);
  writeFileSync(${JSON.stringify(trace)}, JSON.stringify({ dir }));
  assert.equal(options.noTools, "all");
  assert.equal(options.settingsManager.compaction.enabled, false);
  assert.equal(options.settingsManager.retry.enabled, false);
  assert.equal(options.thinkingLevel, ${JSON.stringify(glimmer ? "low" : "off")});
  assert.match(options.resourceLoader.options.systemPromptOverride(), /Transform only the supplied text/);
  assert.equal(options.model.id, ${JSON.stringify(model)});
  assert.equal(options.model.contextWindow, 8192);
  assert.deepEqual(options.model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(options.model.compat.supportsDeveloperRole, false);
  const { baseUrl } = options.modelRuntime.config;
  assert.match(baseUrl, /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/v1$/);
  let beforeRequest;
  for (const factory of options.resourceLoader.options.extensionFactories) factory({
    on(name, handler) {
      assert.equal(name, "before_provider_request");
      beforeRequest = handler;
    },
  });
  return { extensionsResult: { errors: [] }, session: {
    async bindExtensions() {},
    async prompt(input) {
      assert.equal(JSON.parse(input).text, ${JSON.stringify(t.description)});
      const sample = beforeRequest({ payload: { model: options.model.id } });
      assert.equal(sample.temperature, ${glimmer ? 1 : 0});
      assert.equal(sample.top_p, ${glimmer ? 0.95 : "undefined"});
      assert.equal(sample.reasoning_effort, ${JSON.stringify(glimmer ? "low" : "none")});
      const response = await fetch(baseUrl + "/chat/completions", { method: "POST", body: JSON.stringify(sample) });
      assert.equal(response.status, 200);
      const { content } = await response.json();
      this.messages = [{ role: "user" }, {
        role: "assistant", model: options.model.id, provider: options.model.provider,
        stopReason: ${JSON.stringify(piError ? "error" : "stop")}, errorMessage: input,
        content: [{ type: "text", text: content }],
      }];
    },
    async waitForIdle() {},
    dispose() {},
  } };
}
`);

    const out = await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], {
      env: {
        ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state"), SWARM_BOARD_ORGS_DIR: orgs,
        OPENAI_API_KEY: "test-only", HTTP_PROXY: "http://127.0.0.1:1",
      },
    });

    expect(existsSync(cliTrace)).toBe(false);
    expect(out.stderr).toContain(`"localStarted":["${t.identifier}"]`);
    if (remote) {
      expect(await w.store.getTask(t.id)).toMatchObject({ state: { name: "Backlog" }, output: null });
      expect(existsSync(trace)).toBe(false);
      return;
    }
    if (piError) {
      expect(await w.store.getTask(t.id)).toMatchObject({ state: { name: "Backlog" }, output: null });
      expect(out.stderr).not.toContain(t.description);
    } else {
      expect(await w.store.getTask(t.id)).toMatchObject({ state: { name: "In Review" }, output: { body: summary } });
    }
    expect(existsSync(JSON.parse(readFileSync(trace, "utf8")).dir)).toBe(false);
  });

  it("--once leaves the decision loop alone; --decision-loop runs the daily distillation once", async () => {
    const w = await world();
    const t = await w.todo({ project: "web" });
    await w.store.comment(t.id, "Reply in the thread, not by DM");
    const env = { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") };
    const distills = () => w.fakes.calls("claude").filter((c) => c.args.join(" ").includes("--output-format text"));

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], { env });
    expect(distills()).toHaveLength(0);

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once", "--decision-loop"], { env });
    expect(distills()).toHaveLength(1);
    expect(distills()[0]!.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("--rescore judges the Triage tasks without a priority once, then exits without starting anything", async () => {
    const w = await world();
    const drafting = await w.store.createTask(w.org.id, { title: "取締役会の資料のレビュー対応" });
    const drafted = await w.store.createTask(w.org.id, { title: "社内 wiki の誤字", definition: DEF });
    const verdict = (priority: number) =>
      JSON.stringify({ type: "result", result: JSON.stringify({ definition: DEF, priority, highBecause: "due", reason: "r" }) });
    w.fakes.reply("claude", "-p", { contains: "取締役会", stdout: verdict(1) });
    w.fakes.reply("claude", "-p", { contains: "wiki", stdout: verdict(4) });

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--rescore"], {
      env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") },
    });

    expect((await w.store.getTask(drafting.id))!).toMatchObject({ priority: 1, drafting: false, state: { name: "Triage" } });
    expect((await w.store.getTask(drafted.id))!).toMatchObject({ priority: 4, state: { name: "Backlog" } });
    expect(w.fakes.calls("claude")).toHaveLength(2);
    expect(w.fakes.calls("herdr")).toEqual([]);
  });

  it("--reshape --dry-run prints what the reshape would do and changes nothing; --reshape applies it", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "社内 wiki の誤字", definition: DEF, priority: 3 });
    w.fakes.reply("claude", "-p", { contains: "wiki", stdout: JSON.stringify({ type: "result", result: JSON.stringify({ definition: DEF, priority: 4, reason: "r" }) }) });
    const env = { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state") };

    const dry = await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--reshape", "--dry-run"], { env });
    expect(dry.stderr).toContain(`"task":"${t.identifier}"`);
    expect((await w.store.getTask(t.id))!).toMatchObject({ priority: 3, state: { name: "Triage" } });

    await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--reshape", "--limit", "1"], { env });
    expect((await w.store.getTask(t.id))!).toMatchObject({ priority: 4, state: { name: "Backlog" } });
    expect(w.fakes.calls("herdr")).toEqual([]);
  });

  describe("on a machine whose ledger is on another (SWARM_BOARD_DB=ssh://)", () => {
    // ssh to the ledger's host runs `sb ledger-serve` there; here it runs it on the test's ledger.
    const overSsh = async (tools: object) => {
      const w = await world();
      mkProject(w.home, "src", "legal-app");
      const bin = join(w.fakes.root, "ssh-bin");
      mkdirSync(bin, { recursive: true });
      const cli = join(import.meta.dirname, "../../cli/src/bin.ts");
      writeFileSync(join(bin, "ssh"), `#!/bin/sh\nunset SWARM_BOARD_AGENT\nSWARM_BOARD_DB=${JSON.stringify(w.dbPath)} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} ledger-serve\n`);
      writeFileSync(join(bin, "rsync"), "#!/bin/sh\nexit 0\n");
      for (const f of ["ssh", "rsync"]) chmodSync(join(bin, f), 0o755);
      const orgs = join(w.fakes.root, "orgs");
      mkdirSync(join(orgs, "ex"), { recursive: true });
      writeFileSync(join(orgs, "ex", "tools.json"), JSON.stringify(tools));
      const t = await w.todo({ delegate: "claude-code" });
      const out = await promisify(execFile)(process.execPath, [BIN, "--org", "EX", "--once"], {
        env: { ...w.fakes.env, PATH: `${bin}:${w.fakes.env.PATH}`, SWARM_BOARD_DB: "ssh://board-host", SWARM_BOARD_STATE_DIR: join(w.fakes.root, "state"), SWARM_BOARD_ORGS_DIR: orgs },
      });
      return { w, t, out };
    };

    it("starts only the tasks runner.only names, without the Chief of Staff", async () => {
      const { w, t } = await overSsh({ runner: { only: ["legal-app"], agents: ["claude-code"] } });

      expect((await w.store.getTask(t.id))!.state.name).toBe("In Progress");
      expect(w.fakes.herdr().tabs.map((x) => x.label)).toEqual([t.identifier]);
    });

    it("leaves an org without runner.only to the ledger's machine, saying so", async () => {
      const { w, t, out } = await overSsh({ runner: { agents: ["claude-code"] } });

      expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
      expect(w.fakes.calls("herdr")).toEqual([]);
      expect(out.stderr).toMatch(/\[EX\] ALERT .*runner\.only/);
    });
  });
});
