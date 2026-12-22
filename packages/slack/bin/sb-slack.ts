#!/usr/bin/env node
// The resident Slack bot (launchd keeps it alive): the owner's Inbox, one item at a time, in a Slack DM.
// Socket Mode only: an outgoing WebSocket, nothing listens on the Mac.
//
// Env (required): SLACK_APP_TOKEN (xapp-), SLACK_BOT_TOKEN (xoxb-), SWARM_BOARD_SLACK_USER (U…, the only one who may act),
//   SWARM_BOARD_SLACK_ORG (the org's key).
// Env (optional): SWARM_BOARD_DB / SWARM_BOARD_DATABASE_URL (ledger),
//   SWARM_BOARD_STATE_DIR (default ~/.local/state/swarm-board), SWARM_BOARD_WEB_URL (default http://127.0.0.1:4517),
//   SWARM_BOARD_SLACK_INTERVAL_MS (default 3000).
import bolt from "@slack/bolt";
import { markResident, moveChiefOfStaffFiles } from "@swarm-board/cli";
import { openStoreFromEnv } from "@swarm-board/guard";
import { boardOf, createSlackInbox, readConfig, wireBolt, type SlackClient } from "../src/index.ts";

const log = (msg: string) => process.stderr.write(`${new Date().toISOString()} ${msg}\n`);

async function main() {
  const cfg = readConfig(process.env);
  markResident(cfg.stateDir, "slack"); // `sb restore` refuses while this process is alive
  moveChiefOfStaffFiles(cfg.stateDir, process.env.SWARM_BOARD_ORGS_DIR);
  const store = await openStoreFromEnv(boardOf(process.env, cfg.org));
  const app = new bolt.App({ token: cfg.botToken, appToken: cfg.appToken, socketMode: true, logLevel: bolt.LogLevel.WARN });
  const inbox = createSlackInbox({
    store,
    org: cfg.org,
    client: app.client as unknown as SlackClient,
    user: cfg.user,
    stateDir: cfg.stateDir,
    webUrl: cfg.webUrl,
    log,
  });
  wireBolt({ action: (id, fn) => app.action(id, fn), view: (id, fn) => app.view(id, fn), event: (name, fn) => app.event(name, fn) }, inbox, log);
  await app.start();
  log(`sb-slack: connected (org ${cfg.org}, owner ${cfg.user})`);

  let running = true;
  const stop = async () => {
    running = false;
    await app.stop().catch(() => {});
    await store.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (running) {
    await inbox.tick().catch((e: unknown) => log(`ERROR ${e instanceof Error ? e.message : String(e)}`));
    await new Promise((r) => setTimeout(r, cfg.intervalMs));
  }
}

main().catch((e: unknown) => {
  log(`FATAL ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
