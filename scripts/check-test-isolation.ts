#!/usr/bin/env node
// Fails when a package with tests runs them without test-isolation.ts: such tests could open the person's own
// ledger and state folder (a test spawned `sb` without a temp ledger and read the real one).
//   node scripts/check-test-isolation.ts
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const missing: string[] = [];
for (const name of readdirSync(join(repo, "packages"))) {
  const pkg = join(repo, "packages", name, "package.json");
  if (!existsSync(pkg) || !(JSON.parse(readFileSync(pkg, "utf8")) as { scripts?: Record<string, string> }).scripts?.test) continue;
  const config = join(repo, "packages", name, "vitest.config.ts");
  if (!existsSync(config)) missing.push(`packages/${name}: has a test script but no vitest.config.ts`);
  else if (!/setupFiles:\s*\[[^\]]*["']\.\.\/\.\.\/test-isolation\.ts["']/.test(readFileSync(config, "utf8"))) {
    missing.push(`packages/${name}/vitest.config.ts: test.setupFiles must include "../../test-isolation.ts"`);
  }
}
if (missing.length) {
  process.stderr.write(`${missing.join("\n")}\n\nEvery package's tests run under test-isolation.ts (throwaway HOME, no default ledger). Copy the setupFiles line from packages/core/vitest.config.ts.\n`);
  process.exit(1);
}
console.log("check-test-isolation: every package's tests run isolated");
