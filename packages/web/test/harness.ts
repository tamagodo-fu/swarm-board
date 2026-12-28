// Real server + temp SQLite + headless Chrome (playwright-core, channel "chrome").
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { joinLedgers, openSqliteStore, type Store } from "@swarm-board/core";
import { startServer, type RunningServer } from "@swarm-board/server";
import { chromium, type Browser, type Page } from "playwright-core";

export const DIST = fileURLToPath(new URL("../dist", import.meta.url));

export interface Harness {
  store: Store;
  server: RunningServer;
  page: Page;
  /** Uncaught page errors and console errors seen so far. */
  errors: string[];
  close(): Promise<void>;
}

let browser: Browser | null = null;
export async function getBrowser(): Promise<Browser> {
  // The tests share the Chrome of build.ts; the scripts that take screenshots start their own.
  const shared = process.env.SWARM_BOARD_TEST_CHROME;
  browser ??= await (shared ? chromium.connect(shared) : chromium.launch({ channel: "chrome", headless: true }));
  return browser;
}
export async function closeBrowser(): Promise<void> {
  await browser?.close();
  browser = null;
}

export async function open(seedFn: (s: Store) => Promise<unknown>, opts: { landingDelayMs?: number; colorScheme?: "light" | "dark"; artifactsDir?: string; stateDir?: string; sendsOnApproval?: () => boolean; now?: () => Date; joined?: boolean } = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "sb-web-"));
  const ledger = await openSqliteStore(join(dir, "board.db"), { landingDelayMs: opts.landingDelayMs ?? 8000, sendsOnApproval: opts.sendsOnApproval, ...(opts.now ? { now: opts.now } : {}) });
  // `joined`: as the server opens it, with every org at once beside the orgs.
  const store = opts.joined ? joinLedgers({ ledgers: () => [{ id: "one" }], open: async () => ledger, placeFor: () => "one", record: () => undefined, entry: () => "one" }) : ledger;
  await seedFn(store);
  const server = await startServer({ store, port: 0, staticDir: DIST, pollMs: 200, artifactsDir: opts.artifactsDir, stateDir: opts.stateDir });
  const context = await (await getBrowser()).newContext({ viewport: { width: 1440, height: 900 }, colorScheme: opts.colorScheme ?? "light" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  await page.goto(server.url);
  return {
    store,
    server,
    page,
    errors,
    close: async () => {
      await context.close();
      await server.close();
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
