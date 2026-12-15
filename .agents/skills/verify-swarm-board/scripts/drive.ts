#!/usr/bin/env node
// Drive the screen of a run started by `sbv launch`, with headless Chrome (playwright-core, channel "chrome").
//   node drive.ts <run> <journey> [VFY-1]
// Journeys (each takes a screenshot before and after the action, into <run>/evidence/):
//   inbox-approve   the Inbox shows the definition draft of <task> and approves it with its go button
//   board-add       Board → + on the Draft lane → title and URL → 追加
//   board-move      Board → the state button on <task>'s card → On Hold
//   initiative-add  Initiatives → 追加 → name → save, then post an update on its page
//   look            open the org's Inbox and take one screenshot (smoke)
// It prints what it did and exits 1 on a missing element, a page error or a console error.
// Prove the ledger side with `sbv sb <run> tasks get <task> --json` afterwards: the screen is not the proof alone.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(fileURLToPath(import.meta.url), "../../../../..");
const { chromium } = createRequire(join(repo, "packages/web/package.json"))("playwright-core") as typeof import("playwright-core");

const [runArg, journey, task = "VFY-1"] = process.argv.slice(2);
if (!runArg || !journey) {
  console.error("usage: node drive.ts <run> <inbox-approve|board-add|board-move|initiative-add|look> [task]");
  process.exit(2);
}
const run = resolve(runArg);
const url = readFileSync(join(run, "url"), "utf8").trim();
const org = (process.env.SBV_ORG ?? "vfy").toLowerCase();
const evidence = join(run, "evidence");
const tid = (id: string) => `[data-testid="${id}"]`;

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
const shot = async (name: string) => {
  const path = join(evidence, `${journey}-${name}.png`);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
  await page.screenshot({ path });
  console.log(`screenshot ${path}`);
};
const until = async (what: string, check: () => Promise<boolean>) => {
  for (let i = 0; i < 40; i++) {
    if (await check()) return;
    await page.waitForTimeout(200);
  }
  throw new Error(`timed out: ${what}`);
};

try {
  switch (journey) {
    case "look": {
      await page.goto(`${url}/${org}/inbox`);
      await page.locator(`${tid("current")}, ${tid("task-row")}, ${tid("inbox-row")}`).first().waitFor().catch(() => {});
      await shot("inbox");
      break;
    }
    case "inbox-approve": {
      await page.goto(`${url}/${org}/inbox`);
      const current = page.locator(tid("current"));
      await current.waitFor();
      const ref = (await current.locator(tid("ref")).textContent()) ?? "";
      if (ref.trim().split(/\s+/)[0] !== task.toUpperCase()) throw new Error(`the Inbox shows "${ref}", not ${task}`);
      await shot("before");
      await current.locator(tid("go")).click();
      await page.locator(tid("done-line")).first().waitFor();
      await shot("after");
      console.log(`approved the definition of ${task} from the Inbox`);
      break;
    }
    case "board-add": {
      const title = process.env.SBV_TITLE ?? "画面から足した検証のタスク";
      await page.goto(`${url}/${org}/board`);
      const lane = page.locator(`${tid("lane")}[data-col="define"]`);
      await lane.waitFor();
      await shot("before");
      await lane.locator(tid("add")).click();
      const form = page.locator(tid("add-form"));
      await form.getByRole("textbox", { name: "タイトル" }).fill(title);
      await form.getByRole("textbox", { name: "根拠の URL" }).fill("https://example.com/verify-source");
      await form.locator(tid("add-ok")).click();
      await until("the new card in the Draft lane", async () => (await lane.locator(tid("card"), { hasText: title }).count()) === 1);
      await shot("after");
      console.log(`added "${title}" from the Board`);
      break;
    }
    case "board-move": {
      await page.goto(`${url}/${org}/board`);
      const card = page.locator(`${tid("card")}[data-key="${task.toUpperCase()}"]`);
      await card.waitFor();
      await shot("before");
      // the state button: its label is the card's state (Draft, Todo, …) and it holds the status icon
      await card.getByRole("button").filter({ has: page.locator(tid("status-icon")) }).first().click();
      await page.getByRole("menuitem", { name: "On Hold" }).click();
      const backlog = page.locator(`${tid("lane")}[data-col="backlog"]`);
      await until(`${task} in the On Hold lane`, async () => (await backlog.locator(`${tid("card")}[data-key="${task.toUpperCase()}"]`).count()) === 1);
      // On Hold sits at the right end, past a 1440px screen: bring it into the picture
      await backlog.scrollIntoViewIfNeeded();
      await shot("after");
      console.log(`moved ${task} to On Hold from its card`);
      break;
    }
    case "initiative-add": {
      const name = process.env.SBV_TITLE ?? "検証の目標";
      await page.goto(`${url}/${org}/initiatives`);
      await page.locator(tid("initiative-add")).click();
      await page.locator(tid("initiative-form")).getByLabel("名前").fill(name);
      await shot("before");
      await page.locator(tid("initiative-save")).click();
      await page.locator(tid("initiative-row"), { hasText: name }).getByText(name).click();
      await page.locator(tid("update-add")).click();
      await page.locator(`${tid("update-form")} textarea`).fill("検証の更新です");
      await page.locator(tid("update-save")).click();
      await until("the update on the initiative's page", async () => ((await page.locator(tid("update")).first().textContent()) ?? "").includes("検証の更新です"));
      await shot("after");
      console.log(`created "${name}" and posted an update`);
      break;
    }
    default:
      throw new Error(`unknown journey: ${journey}`);
  }
  if (errors.length) throw new Error(errors.join("\n"));
} catch (e) {
  await page.screenshot({ path: join(evidence, `${journey}-failed.png`) }).catch(() => {});
  console.error(`FAIL ${journey}: ${e instanceof Error ? e.message : String(e)}`);
  if (errors.length) console.error(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
