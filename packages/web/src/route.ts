// Where the screen is, as a URL: /<org>/<view>[/<initiative key, its slashes kept>][?task=<identifier>]. Pure
// functions only.
// The server answers every path with index.html, so a URL can be opened, bookmarked and shared.
import type { View } from "./store.ts";

export interface Route {
  /** The org's key, as typed (matched without case). */
  org?: string;
  view?: View;
  /** Initiatives: the initiative open on its own page. */
  initiative?: string;
  /** Board: the task open in the peek panel, by identifier (EX-8). */
  task?: string;
}

/** The path word of each view. The queue is called Inbox on screen. */
const WORD: Record<View, string> = { queue: "inbox", board: "board", initiatives: "initiatives", pulse: "pulse" };
const VIEW_OF = Object.fromEntries(Object.entries(WORD).map(([v, w]) => [w, v])) as Record<string, View>;

export function routeUrl(r: Route): string {
  if (!r.org) return "/";
  const view = r.view ?? "queue";
  const parts = [r.org.toLowerCase(), WORD[view], ...(view === "initiatives" && r.initiative ? r.initiative.split("/") : [])];
  const query = view === "board" && r.task ? `?task=${encodeURIComponent(r.task)}` : "";
  return `/${parts.map(encodeURIComponent).join("/")}${query}`;
}

export function parseRoute(pathname: string, search: string): Route {
  const [org, word, ...rest] = pathname.split("/").filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  const view = word ? VIEW_OF[word.toLowerCase()] : undefined;
  const initiative = rest.join("/");
  const task = new URLSearchParams(search).get("task") ?? undefined;
  return {
    ...(org ? { org } : {}),
    ...(view ? { view } : {}),
    ...(view === "initiatives" && initiative ? { initiative } : {}),
    ...(view === "board" && task ? { task } : {}),
  };
}
