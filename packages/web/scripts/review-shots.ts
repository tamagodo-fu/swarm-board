// Screenshots of the Inbox's decision cards with long material, against a temp ledger.
// Run after `pnpm build`: node scripts/review-shots.ts <outDir> [before|after] [light|dark]
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { closeBrowser, open } from "../test/harness.ts";
import { seedDefinition, seedPermission, seedReview } from "../test/seed-review.ts";

const out = resolve(process.argv[2] ?? "../../docs/reports");
const stage = process.argv[3] ?? "after";
const scheme = process.argv[4] === "dark" ? "dark" : "light";
const suffix = scheme === "dark" ? "-dark" : "";
mkdirSync(out, { recursive: true });

try {
  for (const [name, seed] of [["definition", seedDefinition], ["review", seedReview], ["permission", seedPermission]] as const) {
    const h = await open((s) => seed(s), { colorScheme: scheme });
    try {
      await h.page.locator('[data-testid="current"]').waitFor();
      await h.page.waitForTimeout(500);
      await h.page.screenshot({ path: `${out}/review-ui-${stage}-${name}${suffix}.png` });
      if (h.errors.length) throw new Error(h.errors.join("\n"));
    } finally {
      await h.close();
    }
  }
  console.log(`screenshots → ${out}`);
} finally {
  await closeBrowser();
}
