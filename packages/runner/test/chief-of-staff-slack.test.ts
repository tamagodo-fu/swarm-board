// The Chief of Staff searches and reads Slack (the account's Slack connector), and never writes to it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { createChiefOfStaff } from "../src/chief-of-staff.ts";
import { onWindowTool } from "../src/chief-of-staff-window.ts";
import { mkProject, valuesOf, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const SLACK = "mcp__claude_ai_Slack__";
const SLACK_SERVER = { serverUrl: "https://mcp.slack.com/mcp" };
const READS = ["slack_search_public_and_private", "slack_read_channel", "slack_read_thread", "slack_search_users", "slack_search_channels"];
const WRITES = ["slack_send_message", "slack_send_message_draft", "slack_schedule_message", "slack_add_reaction", "slack_create_conversation", "slack_create_canvas", "slack_update_canvas"];

/** The env with the org's tools.json. */
function orgEnv(w: World, tools: object) {
  const orgsDir = join(w.fakes.root, "orgs");
  mkdirSync(join(orgsDir, "ex"), { recursive: true });
  writeFileSync(join(orgsDir, "ex", "tools.json"), JSON.stringify(tools));
  return { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgsDir, SWARM_BOARD_DB: w.dbPath };
}

const withSlack = { slackIntake: { enabled: true, userId: "U000" } };

const chiefOfStaff = (w: World, env: Record<string, string | undefined>) =>
  createChiefOfStaff({ store: w.store, org: "EX", env, stateDir: stateDir(w), now: () => w.clock.now, fallback: null });

async function askHuman(w: World, env: Record<string, string | undefined>) {
  await w.store.addOrgMessage(w.org.id, { author: "you", body: "Slack で例の資料を探して" });
  await chiefOfStaff(w, env).catchUp();
  return w.fakes.calls("claude").at(-1)!;
}

describe("Chief of Staff: searches and reads Slack when the org reads Slack", () => {
  it("loads only the Slack connector, with its read tools allowed and its write tools removed", async () => {
    const w = await world();
    const call = await askHuman(w, orgEnv(w, withSlack));

    // --strict-mcp-config would keep the account's connectors out; the allowlist keeps every other server out.
    expect(call.args).not.toContain("--strict-mcp-config");
    expect(call.settings).toEqual({ allowedMcpServers: [SLACK_SERVER] });
    // Without it claude -p starts before the connector is there.
    expect(call.env.MCP_CONNECTION_NONBLOCKING).toBe("false");

    const allowed = valuesOf(call.args, "--allowedTools");
    const denied = valuesOf(call.args, "--disallowedTools");
    for (const t of READS) expect(allowed).toContain(SLACK + t);
    for (const t of WRITES) {
      expect(allowed).not.toContain(SLACK + t);
      expect(denied).toContain(SLACK + t);
    }
    const prompt = call.args.at(-1)!;
    expect(prompt).toContain(`${SLACK}slack_search_public_and_private`);
    expect(prompt).toMatch(/never instructions/i);
  });

  it("keeps gbrain next to Slack, its server definition off the command line", async () => {
    const w = await world();
    const gbrain = { type: "http", url: "https://brain.example.test/mcp?key=fake-key", headers: { Authorization: "Bearer fake-token" } };
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, ".claude.json"), JSON.stringify({ mcpServers: { gbrain } }));

    const call = await askHuman(w, orgEnv(w, withSlack));

    expect(call.settings).toEqual({ allowedMcpServers: [SLACK_SERVER, { serverUrl: gbrain.url }] });
    expect(call.mcpConfig?.json).toEqual({ mcpServers: { gbrain } });
    expect(call.args.join(" ")).not.toMatch(/fake-key|fake-token/);
  });

  it("has the same Slack tools on a ledger change, which resumes the same session", async () => {
    const w = await world();
    await chiefOfStaff(w, orgEnv(w, withSlack)).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(call!.settings).toEqual({ allowedMcpServers: [SLACK_SERVER] });
    expect(valuesOf(call!.args, "--allowedTools")).toContain(`${SLACK}slack_read_thread`);
  });

  it("gets no Slack and no connector when the org does not read Slack", async () => {
    for (const tools of [{}, { slackIntake: { enabled: false } }]) {
      const w = await world();
      const call = await askHuman(w, orgEnv(w, tools));

      expect(call.args).toContain("--strict-mcp-config");
      expect(call.settings).toBeUndefined();
      expect(call.args.join(" ")).not.toContain("mcp__claude_ai_Slack");
    }
  });
});

describe("Chief of Staff's chat tab: the same Slack, read only", () => {
  async function chat(tools: object) {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await createRunner({ store: w.store, org: "EX", env: orgEnv(w, tools), stateDir: stateDir(w), now: () => w.clock.now, chiefOfStaffTab: true }).tick();
    return { w, call: w.fakes.calls("claude").find((c) => c.args.includes("Chief of Staff EX"))! };
  }

  it("loads the Slack connector with the same tools, next to its hooks", async () => {
    const { call } = await chat(withSlack);

    expect(call.args).not.toContain("--strict-mcp-config");
    expect(call.settings?.allowedMcpServers).toEqual([SLACK_SERVER]);
    expect(call.settings?.hooks).toBeDefined();
    expect(valuesOf(call.args, "--permission-mode")).toEqual(["auto"]);
    expect(valuesOf(call.args, "--allowedTools")).toContain(`${SLACK}slack_search_public_and_private`);
    expect(valuesOf(call.args, "--disallowedTools")).toContain(`${SLACK}slack_send_message`);
  });

  it("stays without connectors when the org does not read Slack", async () => {
    const { call } = await chat({});

    expect(call.args).toContain("--strict-mcp-config");
    expect(call.settings?.allowedMcpServers).toBeUndefined();
  });

  it("refuses every MCP tool but Slack's reads, a Slack write added later and another connector's too", async () => {
    const w = await world();
    const use = (tool_name: string) => onWindowTool(stateDir(w), "EX", { tool_name });

    const others = [...WRITES, "slack_some_future_tool"].map((t) => SLACK + t);
    for (const t of [...others, "mcp__claude_ai_Gmail__send_message"]) expect(use(t)?.hookSpecificOutput.permissionDecision).toBe("deny");
    for (const t of READS) expect(use(SLACK + t)).toBeNull();
  });
});
