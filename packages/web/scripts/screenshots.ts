// Screenshots of Inbox / Board / List / detail / Initiatives / one initiative / Pulse / weekly report against a temp ledger.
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
  const org = (await h.store.getOrg("EX"))!;
  const CHIEF_OF_STAFF = { kind: "agent", name: "chief-of-staff" } as const;
  const KR = "example-company/KR1-1";
  const update = (key: string, health: "onTrack" | "atRisk" | "offTrack", body: string) => h.store.postInitiativeUpdate(org.id, key, { health, body }, CHIEF_OF_STAFF);
  await update(KR, "atRisk", "事例集の 3 件で効果の数字が見つかっていません。あなたの判断を待っています。");
  await update(KR, "onTrack", "追加要件の比較と議事録の共有が終わりました。次は打ち合わせの設定です。");
  await update("example-company/KR1-2", "atRisk", "権限のグループ名の制限で、一部のチームが登録できていません。");
  await update("example-company/KR2-1", "offTrack", "試行の返事がそろわず、展開の案が動いていません。");
  const own = await h.store.createInitiative(org.id, { name: "法務の確認を 2 日以内にする", owner: "you", status: "Active", targetDate: "2027-03-31", parentKey: KR, projects: ["legal-app"] });
  await update(own.key, "onTrack", "最初のチームとの打ち合わせを設定しています。");
  await tid("nav-initiatives").click();
  await tid("initiative-row").first().waitFor();
  await tid("update").first().waitFor({ state: "detached" }).catch(() => {});
  await page.getByText("On track").first().waitFor();
  await page.mouse.move(0, 0);
  await shot("initiatives");
  await page.locator(`[data-initiative="${KR}"]`).getByText("主要な業務の流れ").click();
  await tid("update").nth(1).waitFor();
  await page.mouse.move(0, 0);
  await shot("initiative");
  await tid("nav-pulse").click();
  await tid("update").nth(4).waitFor();
  await page.mouse.move(0, 0);
  await shot("pulse");
  await h.store.draftInitiativeUpdate(org.id, KR, { health: "onTrack", body: "今週は 2 件が完了しました。打ち合わせの設定が次です。" }, CHIEF_OF_STAFF);
  await h.store.draftInitiativeUpdate(org.id, own.key, { health: "atRisk", body: "担当者の返事を待っています。" }, CHIEF_OF_STAFF);
  await tid("nav-queue").click();
  await tid("report-row").click();
  await tid("report").waitFor();
  await page.waitForTimeout(400);
  await shot("weekly-report");
  if (h.errors.length) throw new Error(h.errors.join("\n"));
  console.log(`screenshots → ${out}`);
} finally {
  await h.close();
  await closeBrowser();
}
