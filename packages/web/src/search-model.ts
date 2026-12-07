// Searching the tasks the screen already holds: plain text matching, no LLM and no network, so a search costs nothing.
import type { Task } from "@swarm-board/core/types";

export const SEARCH_LIMIT = 30;

/** Same letter whatever its width or case; any run of white space is one space. */
const fold = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

const head = (t: Task): string => fold([t.identifier, t.title].join(" "));
const body = (t: Task): string =>
  fold(
    [
      t.description, t.project ?? "", ...t.labels, ...t.premises,
      t.definition?.outcome ?? "", ...(t.definition?.acceptance ?? []), t.definition?.deliverableForm ?? "",
      t.output?.body ?? "", t.output?.to ?? "",
    ].join(" "),
  );

/** Tasks that contain every word of the query (any state, archived too): title and identifier matches first, then the latest updated. */
export function searchTasks(tasks: readonly Task[], query: string): Task[] {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const hits: Array<{ t: Task; inHead: boolean }> = [];
  for (const t of tasks) {
    const h = head(t);
    const all = `${h} ${body(t)}`;
    if (words.every((w) => all.includes(w))) hits.push({ t, inHead: words.every((w) => h.includes(w)) });
  }
  hits.sort((a, b) => Number(b.inHead) - Number(a.inHead) || b.t.updatedAt.localeCompare(a.t.updatedAt));
  return hits.slice(0, SEARCH_LIMIT).map((x) => x.t);
}
