import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ALL_ORGS } from "@swarm-board/core";
import { ACT_SB, READ_ONLY_SB } from "./chief-of-staff-tools.ts";
import { run, type Env } from "./exec.ts";

const SB = fileURLToPath(new URL("../../cli/src/bin.ts", import.meta.url));
const TIMEOUT_MS = 120_000;
export const CODEX_BOARD_READS = READ_ONLY_SB.filter((command) => command !== "orgs list");
const TOOL = {
  type: "function",
  name: "swarm_board",
  description: "Run an allowed sb command. Pass each argument separately, without the leading sb. Use --said to quote the user's request for any write.",
  deferLoading: false,
  inputSchema: { type: "object", properties: { args: { type: "array", items: { type: "string" } } }, required: ["args"], additionalProperties: false },
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

async function boardTool(request: unknown, env: Env, cwd: string, replay: boolean) {
  const { args } = record(request);
  if (!Array.isArray(args) || args.length > 24 || !args.every((arg): arg is string => typeof arg === "string" && arg.length <= 8000 && !arg.includes("\0"))) {
    throw new Error("Invalid sb arguments");
  }
  const command = args[0] === "handoffs" ? "handoffs" : args.slice(0, 2).join(" ");
  const allowed = CODEX_BOARD_READS.includes(command) || (!replay && ACT_SB.includes(command));
  // Over every org, --org says which one a read or a new task is for.
  const all = env.SWARM_BOARD_ORG === ALL_ORGS;
  if (!allowed || args.some((arg) => arg === "--" || /^--(?:db|agent|send)(?:=|$)/.test(arg) || (!all && /^--org(?:=|$)/.test(arg)))) throw new Error("This sb command is unavailable");
  const actsOnTask = ACT_SB.includes(command) && command !== "chief-of-staff dev" && command !== "chief-of-staff delegate";
  if (actsOnTask || command === "tasks get") {
    const identifier = args[2]?.toUpperCase() ?? "";
    const [, key] = /^([A-Z][A-Z0-9]*)-\d+$/.exec(identifier) ?? [];
    if (!key || (!all && key !== env.SWARM_BOARD_ORG?.toUpperCase())) throw new Error("Use a task identifier from this org immediately after the command");
  }
  const flags = command === "chief-of-staff move" ? ["--no-send"] : [];
  // The CLI validates write arguments and checks --said against this turn before acting.
  return (await run(process.execPath, [SB, ...args.slice(0, 2), ...flags, ...args.slice(2)], env, { cwd, timeoutMs: 10_000 })).slice(0, 24_000);
}

/** No local execution environment, user hooks, connectors, or general shell. One explicit board tool per turn. */
export async function codexChatTurn(o: { prompt: string; rules: string; env: Env; cwd: string; replay: boolean }): Promise<string> {
  const env = { HOME: o.env.HOME, CODEX_HOME: o.env.CODEX_HOME, PATH: o.env.PATH, TMPDIR: o.env.TMPDIR };
  const disabled = ["apps", "plugins", "hooks", "browser_use", "in_app_browser", "multi_agent_v2", "shell_tool"];
  const flags = [...disabled.flatMap((key) => ["--disable", key]), "-c", "web_search=\"disabled\"", "-c", "agents.enabled=false"];
  const child = spawn("codex", ["app-server", ...flags], { env, cwd: o.cwd, stdio: ["pipe", "pipe", "ignore"], signal: AbortSignal.timeout(TIMEOUT_MS) });
  let error: Error | undefined;
  child.on("error", (err) => { error = err; });
  child.stdin.on("error", (err) => { error = err; });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const send = (msg: object) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  let answer = "";
  let threadId: string | null = null;
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "swarm-board", version: "1" }, capabilities: { experimentalApi: true } } });
    for await (const line of lines) {
      const { id, method, params, result, error: rpcError } = record(JSON.parse(line));
      const data = record(result);
      if (rpcError) throw new Error(`Codex: ${String(record(rpcError).message ?? "request failed")}`);
      if (id === 1 && !method) {
        send({ method: "initialized" });
        send({ id: 2, method: "account/read", params: { refreshToken: false } });
      } else if (id === 2 && !method) {
        if (record(data.account).type !== "chatgpt") throw new Error("Codex chat fallback requires a ChatGPT login");
        send({ id: 3, method: "config/read", params: { includeLayers: false } });
      } else if (id === 3 && !method) {
        // An empty MCP table merges with the user's table. Disable every effective server separately.
        const configs = Object.keys(record(record(data.config).mcp_servers));
        if (configs.some((name) => !/^[A-Za-z0-9_-]+$/.test(name))) throw new Error("Unsupported MCP server name in Codex configuration");
        const config = Object.fromEntries(configs.map((name) => [`mcp_servers.${name}.enabled`, false]));
        send({ id: 4, method: "thread/start", params: { config, ephemeral: true, environments: [], modelProvider: "openai", sandbox: "read-only", approvalPolicy: "never", developerInstructions: o.rules, dynamicTools: [TOOL] } });
      } else if (id === 4 && !method) {
        const thread = record(data.thread).id;
        if (typeof thread !== "string") throw new Error("Codex did not open a chat");
        threadId = thread;
        send({ id: 5, method: "mcpServerStatus/list", params: { threadId } });
      } else if (id === 5 && !method) {
        if (!threadId || !Array.isArray(data.data) || data.nextCursor || data.data.some((s) => record(s).runtimeStatus !== "disabled")) {
          throw new Error("Codex chat fallback could not confirm all MCP servers are disabled");
        }
        send({ id: 6, method: "turn/start", params: { threadId, effort: "low", input: [{ type: "text", text: o.prompt, text_elements: [] }] } });
      } else if (method === "item/tool/call" && (typeof id === "string" || typeof id === "number")) {
        const request = record(params);
        const out = request.tool === TOOL.name ? await boardTool(request.arguments, o.env, o.cwd, o.replay).then(
          (text) => ({ success: true, text }), (err: unknown) => ({ success: false, text: err instanceof Error ? err.message : String(err) }),
        ) : { success: false, text: "Unknown tool" };
        send({ id, result: { success: out.success, contentItems: [{ type: "inputText", text: out.text }] } });
      } else if (id !== undefined && method) {
        send({ id, error: { code: -32601, message: "This capability is unavailable" } });
      } else if (method === "item/completed") {
        const item = record(record(params).item);
        if (item.type === "agentMessage" && typeof item.text === "string") answer = item.text;
      } else if (method === "turn/completed") {
        if (record(record(params).turn).status === "completed" && answer.trim()) return answer.trim();
        throw new Error("Codex did not complete the reply");
      }
    }
    if (error?.name === "AbortError") throw new Error("Codex の応答が2分の制限時間を超えました");
    throw error ?? new Error("Codex disconnected before replying");
  } finally {
    lines.close();
    child.kill();
  }
}
