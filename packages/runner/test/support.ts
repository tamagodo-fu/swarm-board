import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openSqliteStore, type Org, type Store, type TaskInput } from "@swarm-board/core";
import { makeFakes, type Fakes } from "./fakes.ts";

export const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

export interface World {
  store: Store;
  org: Org;
  dbPath: string;
  fakes: Fakes;
  clock: { now: Date; advance(ms: number): void };
  home: string;
  /** A ready Todo task in `project`. */
  todo(input?: Partial<TaskInput>): ReturnType<Store["createTask"]>;
}

export async function world(): Promise<World> {
  const fakes = makeFakes();
  const home = fakes.env.HOME!;
  const clock = {
    now: new Date("2026-11-22T09:00:00.000Z"),
    advance(ms: number) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
  const dbPath = join(fakes.root, "board.db");
  const store = await openSqliteStore(dbPath, { now: () => clock.now });
  const org = await store.createOrg({ key: "EX", name: "Example" });
  return {
    store,
    org,
    dbPath,
    fakes,
    clock,
    home,
    todo: (input = {}) =>
      store.createTask(org.id, {
        title: "Reply to legal",
        definition: DEF,
        goal: "room/KR1-1",
        project: "legal-app",
        state: "Todo",
        attachments: [{ url: "https://example.com/source", title: "source" }],
        ...input,
      }),
  };
}

export function mkProject(home: string, parent: string, name: string): string {
  const dir = join(home, parent, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
