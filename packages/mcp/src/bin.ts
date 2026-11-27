#!/usr/bin/env node
// swarm-board MCP server over stdio. Board location: SWARM_BOARD_DB / SWARM_BOARD_DATABASE_URL (same as `sb`).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { openStoreFromEnv } from "@swarm-board/cli";
import { createServer } from "./index.ts";

const store = await openStoreFromEnv(process.env);
const server = createServer({ store, env: process.env });
const transport = new StdioServerTransport();
transport.onclose = () => void store.close();
await server.connect(transport);
