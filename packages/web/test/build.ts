// Before the browser tests: build the web (they run against the real server serving dist/) and start the one Chrome
// they share. Starting one per file took longer than many of the files; each test still has a browser context of its own.
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { build } from "vite";

export default async function setup() {
  const [chrome] = await Promise.all([
    chromium.launchServer({ channel: "chrome", headless: true }),
    build({ root: fileURLToPath(new URL("..", import.meta.url)), logLevel: "warn" }),
  ]);
  process.env.SWARM_BOARD_TEST_CHROME = chrome.wsEndpoint(); // the test workers inherit it (harness.ts)
  return () => chrome.close();
}
