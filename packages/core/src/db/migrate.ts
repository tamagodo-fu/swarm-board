import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./sql.ts";

/** <repo>/migrations, resolved from packages/core/src/db/. */
export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../../../../migrations", import.meta.url));

export async function migrate(db: Db, dir = DEFAULT_MIGRATIONS_DIR): Promise<void> {
  await db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((await db.all<{ version: string }>("SELECT version FROM schema_migrations")).map((r) => r.version));
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const statements = readFileSync(join(dir, f), "utf8")
      .replace(/--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await db.transaction(async (tx) => {
        for (const stmt of statements) await tx.run(stmt);
        await tx.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", [f, new Date().toISOString()]);
      });
    } catch (err) {
      // The server and the runner start together and migrate the same ledger: the other one may have applied it
      // between our read and our write. Then it is done; anything else is a real failure.
      const now = await db.all<{ version: string }>("SELECT version FROM schema_migrations WHERE version = ?", [f]);
      if (!now.length) throw err;
    }
  }
}
