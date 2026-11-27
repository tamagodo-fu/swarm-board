// Read OKR yaml into Goal inputs. One file per team: `team`, optional `parent` team, `version`, and `objectives`
// (`id`, `statement`, `parent_id`, `key-results` with `id`, `statement`, `type`, `parent_id`, `milestones`).
// orgs/example/goals/okr/ is an example. Read-only: the yaml is the SSoT and is never written.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GoalInput } from "@swarm-board/core";
import { parse } from "yaml";

interface KeyResultYaml {
  id: string;
  statement?: string;
  type?: string;
  parent_id?: string;
  milestones?: Record<string, unknown>;
}
interface ObjectiveYaml {
  id: string;
  statement?: string;
  parent_id?: string;
  "key-results"?: KeyResultYaml[];
}
interface OkrYaml {
  version?: unknown;
  team: string;
  parent?: string;
  objectives?: ObjectiveYaml[];
}

/** The milestone column swarm-board shows. */
export const MILESTONE = "2027-03";

const text = (v: unknown): string | null => {
  const s = v == null ? "" : String(v).trim();
  return s ? s : null;
};

export function goalsFromOkr(doc: OkrYaml): GoalInput[] {
  const team = text(doc.team);
  if (!team) throw new Error("OKR yaml has no `team`");
  const version = text(doc.version);
  const parentTeam = text(doc.parent);
  const key = (id: string) => `${team}/${id}`;
  const parentKey = (parentId: string | undefined) => (parentTeam && parentId ? `${parentTeam}/${parentId}` : null);
  const out: GoalInput[] = [];
  for (const o of doc.objectives ?? []) {
    const oKey = key(o.id);
    out.push({
      key: oKey,
      type: "Objective",
      kind: null,
      parentKey: parentKey(o.parent_id),
      objectiveKey: null,
      statement: text(o.statement) ?? "",
      milestone: null,
      source: "",
      version,
    });
    for (const kr of o["key-results"] ?? []) {
      out.push({
        key: key(kr.id),
        type: "Key Result",
        kind: text(kr.type),
        parentKey: parentKey(kr.parent_id) ?? oKey,
        objectiveKey: oKey,
        statement: text(kr.statement) ?? "",
        milestone: text(kr.milestones?.[MILESTONE]),
        source: "",
        version,
      });
    }
  }
  return out;
}

/** Every `*.yaml` in the folder, in file-name order. `source` is the file path. */
export function readOkrDir(dir: string): GoalInput[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .sort()
    .flatMap((f) => {
      const file = join(dir, f);
      return goalsFromOkr(parse(readFileSync(file, "utf8")) as OkrYaml).map((g) => ({ ...g, source: file }));
    });
}
