// Screenshots of Inbox / Board / List / detail / Goals / Summary against a temp ledger.
// Run after `pnpm build`: node scripts/screenshots.ts [outDir] [light|dark]
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { closeBrowser, open } from "../test/harness.ts";
import { seed } from "../test/seed.ts";

const out = resolve(process.argv[2] ?? "../../docs/reports/q-web-astryx");
const scheme = process.argv[3] === "dark" ? "dark" : "light";
const suffix = scheme === "dark" ? "-dark" : "";
mkdirSync(out, { recursive: true });

const h = await open(seed, { colorScheme: scheme });
const { page } = h;
const tid = (id: string) => page.locator(`[data-testid="${id}"]`);
const shot = (name: string) => page.screenshot({ path: `${out}/${name}${suffix}.png` });
try {
  await tid("current").waitFor();
  await page.waitForTimeout(300);
  await shot("inbox");
  await tid("nav-board").click();
  await tid("card").first().waitFor();
  await page.mouse.move(0, 0);
  await shot("board");
  // the lanes scroll sideways like Linear's; a wide screen shows all of them
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.waitForTimeout(500);
  await shot("board-wide");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[data-testid="card"]', { hasText: "担当者リスト" }).click();
  await tid("detail").waitFor();
  await page.waitForTimeout(200);
  await shot("detail");
  await tid("layout-list").click();
  await tid("row").first().waitFor();
  await page.waitForTimeout(200);
  await shot("list");
  await tid("nav-goals").click();
  await page.locator("[data-goal]").first().waitFor();
  await shot("goals");
  await tid("nav-summary").click();
  await tid("stat-done").waitFor();
  await shot("summary");
  if (h.errors.length) throw new Error(h.errors.join("\n"));
  console.log(`screenshots → ${out}`);
} finally {
  await h.close();
  await closeBrowser();
}
