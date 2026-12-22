// Search over decision rules (handoffs) and the person's decision history (events), for agents deciding on their own.
// Candidates come from FTS5 trigram on SQLite and substring match on Postgres (pg_trgm extracts no trigrams from
// Japanese under the C locale); both are ranked the same way here, by how many of the query's n-grams a text holds
// (a trigram counts twice a bigram: Japanese words are often two characters, so bigrams keep recall).
import type { Db, Param, Row } from "../db/sql.ts";
import type { EventType, RuleHit } from "../types.ts";
import type { Ctx } from "./context.ts";

type R = Row & Record<string, any>;

/** The person's judgement (same set the distiller reads). */
const DECISION_TYPES: EventType[] = ["comment", "feedback", "rejected", "archived", "approved_definition", "approved_output", "ask_answered"];
const PERSON = "you";
export const RULES_LIMIT = 5;
const MAX_GRAMS = 64;

/** Lowercased query n-grams: the bigrams and trigrams of each word. */
export function queryGrams(query: string): string[] {
  const grams = new Set<string>();
  for (const word of query.toLowerCase().split(/[\s、。,.!?！？「」()()・:：;；"'`]+/u)) {
    const chars = Array.from(word);
    for (const n of [3, 2]) for (let i = 0; i + n <= chars.length; i++) grams.add(chars.slice(i, i + n).join(""));
  }
  return [...grams].slice(0, MAX_GRAMS);
}

const weight = (g: string) => (Array.from(g).length >= 3 ? 2 : 1);

/** SQLite: FTS5 trigram indexes kept by triggers (idempotent; rebuilt when first made). */
export async function ensureSearchIndex(db: Db): Promise<void> {
  if (db.backend !== "sqlite") return;
  for (const [table, col] of [
    ["events", "body"],
    ["handoffs", "text"],
  ] as const) {
    const fts = `${table}_fts`;
    const exists = await db.get("SELECT 1 AS x FROM sqlite_master WHERE name = ?", [fts]);
    if (exists) continue;
    // Several processes open the same file (runner, server, hooks): one transaction, and IF NOT EXISTS throughout.
    await db.exec(`
      BEGIN IMMEDIATE;
      CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(${col}, content='${table}', content_rowid='rowid', tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS ${fts}_ai AFTER INSERT ON ${table} BEGIN INSERT INTO ${fts}(rowid, ${col}) VALUES (new.rowid, new.${col}); END;
      CREATE TRIGGER IF NOT EXISTS ${fts}_ad AFTER DELETE ON ${table} BEGIN INSERT INTO ${fts}(${fts}, rowid, ${col}) VALUES ('delete', old.rowid, old.${col}); END;
      CREATE TRIGGER IF NOT EXISTS ${fts}_au AFTER UPDATE OF ${col} ON ${table} BEGIN
        INSERT INTO ${fts}(${fts}, rowid, ${col}) VALUES ('delete', old.rowid, old.${col});
        INSERT INTO ${fts}(rowid, ${col}) VALUES (new.rowid, new.${col});
      END;
      INSERT INTO ${fts}(${fts}) VALUES ('rebuild');
      COMMIT;
    `);
  }
}

/** A WHERE fragment: the row's `col` (alias.col) holds at least one of the grams. */
function matchClause(backend: Db["backend"], table: "events" | "handoffs", alias: string, col: string, grams: string[]): [string, Param[]] {
  if (backend === "postgres") return [`(${grams.map(() => `strpos(lower(${alias}.${col}), ?) > 0`).join(" OR ")})`, grams];
  const tri = grams.filter((g) => Array.from(g).length >= 3);
  const short = grams.filter((g) => Array.from(g).length < 3);
  const parts: string[] = [];
  const params: Param[] = [];
  if (tri.length) {
    parts.push(`${alias}.rowid IN (SELECT rowid FROM ${table}_fts WHERE ${table}_fts MATCH ?)`);
    params.push(tri.map((g) => `"${g.replaceAll('"', '""')}"`).join(" OR "));
  }
  for (const g of short) {
    parts.push(`instr(lower(${alias}.${col}), ?) > 0`);
    params.push(g);
  }
  return [`(${parts.join(" OR ")})`, params];
}

export function searchApi(ctx: Ctx) {
  const { db } = ctx;
  return {
    async searchRules(orgId: string, query: string, opts: { project?: string; limit?: number } = {}): Promise<RuleHit[]> {
      const grams = queryGrams(query);
      if (!grams.length) return [];
      const project = opts.project ? [" AND p.name = ?", [opts.project]] as const : (["", []] as const);

      const [ruleMatch, ruleParams] = matchClause(db.backend, "handoffs", "h", "text", grams);
      const rules = await db.all<R>(
        `SELECT h.id, h.text, h.created_at, p.name AS project FROM handoffs h JOIN projects p ON p.id = h.project_id
         WHERE h.org_id = ? AND h.retired_at IS NULL${project[0]} AND ${ruleMatch}`,
        [orgId, ...project[1], ...ruleParams],
      );
      const [eventMatch, eventParams] = matchClause(db.backend, "events", "e", "body", grams);
      const decisions = await db.all<R>(
        `SELECT e.id, e.body, e.type, e.created_at, t.number, t.title, o.key AS org_key, p.name AS project
         FROM events e JOIN tasks t ON t.id = e.task_id JOIN orgs o ON o.id = e.org_id LEFT JOIN projects p ON p.id = t.project_id
         WHERE e.org_id = ? AND e.actor_kind = 'human' AND e.actor_name = ? AND e.type IN (${DECISION_TYPES.map(() => "?").join(", ")})
           AND NOT EXISTS (SELECT 1 FROM events u WHERE u.undoes_event_id = e.id)${project[0]} AND ${eventMatch}`,
        [orgId, PERSON, ...DECISION_TYPES, ...project[1], ...eventParams],
      );

      const total = grams.reduce((n, g) => n + weight(g), 0);
      const score = (text: string) => {
        const lower = text.toLowerCase();
        return grams.reduce((n, g) => n + (lower.includes(g) ? weight(g) : 0), 0) / total;
      };
      const hits: RuleHit[] = [
        ...rules.map((r): RuleHit => ({ kind: "rule", id: r.id, project: r.project, text: r.text, at: r.created_at, score: score(r.text) })),
        ...decisions
          .filter((r) => String(r.body).trim())
          .map(
            (r): RuleHit => ({
              kind: "decision",
              id: r.id,
              project: r.project ?? null,
              text: String(r.body).trim(),
              at: r.created_at,
              score: score(r.body),
              task: `${r.org_key}-${r.number}`,
              taskTitle: r.title,
              type: r.type,
            }),
          ),
      ];
      // Most related first; on a tie a rule before history, then the newer.
      return hits
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score || (a.kind === b.kind ? 0 : a.kind === "rule" ? -1 : 1) || b.at.localeCompare(a.at))
        .slice(0, opts.limit ?? RULES_LIMIT);
    },
  };
}
