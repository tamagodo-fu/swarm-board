// Screenshots of the Inbox chat, from sending to the secretary's reply (docs/reports/y-inbox-chat/).
// Real server on a free port + a temp ledger; the reply is a `secretary` line written straight to it.
// Run after a build: `pnpm build && node test/chat-shots.ts`.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closeBrowser, open } from "./harness.ts";
import { seed } from "./seed.ts";

const out = fileURLToPath(new URL("../../../docs/reports/y-inbox-chat/", import.meta.url));
mkdirSync(out, { recursive: true });

let s!: Awaited<ReturnType<typeof seed>>;
const h = await open(async (store) => (s = await seed(store)));
const page = h.page;
const shot = (name: string) => page.screenshot({ path: `${out}${name}.png` });
const tid = (id: string) => `[data-testid="${id}"]`;
try {
  await page.locator(tid("current")).waitFor();
  await shot("0-before");

  const box = page.getByRole("textbox", { name: "メッセージ" });
  await box.fill(`${s.def2} どうなってる?`);
  await box.press("Enter");
  await page.locator(tid("sec-waiting")).waitFor();
  await shot("1-sent-waiting");

  await h.store.addOrgMessage(s.orgId, { author: "secretary", body: `${s.def2} は定義の下書きを agent が書いているところです。承認待ちに来たらここに出します。`, refs: [s.def2] });
  await page.locator(tid("sec-line")).waitFor();
  await page.locator(tid("sec-waiting")).waitFor({ state: "detached" });
  await shot("2-reply");

  await h.store.addOrgMessage(s.orgId, { author: "secretary", body: `${s.review} がレビュー待ちで届きました`, refs: [s.review] });
  await page.locator(tid("report-line")).waitFor();
  await shot("3-report-vs-reply");

  await box.fill("返事が来ない場合はどう見える?");
  await box.press("Enter");
  await page.locator(tid("sec-waiting")).waitFor();
  await page.clock.install();
  await page.clock.fastForward("05:30");
  await page.locator(tid("sec-failed")).waitFor();
  await shot("4-timeout");
  console.log(`screenshots in ${out}`);
} finally {
  await h.close();
  await closeBrowser();
}
