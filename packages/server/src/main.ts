#!/usr/bin/env node
// swarm-board server. Env: SWARM_BOARD_PORT (default 4517), SWARM_BOARD_WEB (built web dir), and the ledger
// (SWARM_BOARD_DATABASE_URL / SWARM_BOARD_DB / SWARM_BOARD_PG_SCHEMA, the same rule as `sb`: packages/cli/src/open.ts).
// SWARM_BOARD_STATE_DIR (default ~/.local/state/swarm-board): its artifacts/ folder holds the files agents attached,
// its queue/ folder the runner's start line. Beside it, <state>-chat-files/ holds the files given to the Chief of Staff.
// SWARM_BOARD_AGENT_PORT (off unless set): a second port for confined agent panes (src/agent-api.ts); the runner
// reads the same variable.
// `herdr` on PATH: your messages to a task and 止める reach the agent's pane through it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { markResident, moveChatFiles, moveChiefOfStaffFiles } from "@swarm-board/cli";
import { ledgerFromEnv, ledgerOf, openStoreFromEnv, tableOf, type Ledger } from "@swarm-board/cli/open";
import { startAgentServer } from "./agent-api.ts";
import { startServer } from "./serve.ts";

const env = process.env;
const port = Number(env.SWARM_BOARD_PORT ?? 4517);
const defaultWeb = join(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
const web = resolve(env.SWARM_BOARD_WEB ?? defaultWeb);
const stateDir = env.SWARM_BOARD_STATE_DIR || join(homedir(), ".local/state/swarm-board");
const artifactsDir = join(stateDir, "artifacts");

const agentPort = Number(env.SWARM_BOARD_AGENT_PORT || 0);
// The same port would hand the person's API, which has no login, to whatever may reach the agent port.
if (agentPort && agentPort === port) throw new Error("SWARM_BOARD_AGENT_PORT must not be SWARM_BOARD_PORT");

markResident(stateDir, "server"); // `sb restore` refuses while this process is alive
moveChatFiles(stateDir);
moveChiefOfStaffFiles(stateDir, env.SWARM_BOARD_ORGS_DIR);
const store = await openStoreFromEnv(env);
const server = await startServer({ store, port, staticDir: existsSync(web) ? web : undefined, artifactsDir, stateDir, env });
// The person's server stays up without it: the runner then refuses to start the confined panes, and says why.
const agents = agentPort
  ? await startAgentServer({ store, stateDir, port: agentPort }).catch((err: unknown) => {
      console.error(`swarm-board: could not open the agent port ${agentPort}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    })
  : null;
if (agents) console.log(`swarm-board: ${agents.url} (agent port)`);
// The Postgres URL carries a password: it is named, never printed.
const named = (l: Ledger) => (l.kind === "postgres" ? "postgres" : l.kind === "ssh" ? `ssh://${l.host}` : l.path);
const orgs = Object.keys(tableOf(env)?.orgs ?? {});
console.log(`swarm-board: ${server.url} (db: ${orgs.length ? orgs.map((o) => `${o} ${named(ledgerOf(env, o)!)}`).join(", ") : named(ledgerFromEnv(env))})`);

const stop = async () => {
  await server.close();
  await agents?.close();
  await store.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
