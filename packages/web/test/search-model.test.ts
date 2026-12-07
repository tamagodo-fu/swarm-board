import type { Task } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { searchTasks } from "../src/search-model.ts";

let n = 0;
const task = (x: Partial<Task> = {}): Task =>
  ({ id: `t${++n}`, identifier: `EX-${n}`, title: `task ${n}`, description: "", labels: [], premises: [], definition: null, output: null, project: null, updatedAt: `2026-11-${10 + n}T00:00:00Z`, ...x }) as unknown as Task;

describe("task search", () => {
  it("finds by the title, the description, the definition and the output, without case", () => {
    const a = task({ title: "Fix Login" });
    const b = task({ description: "the login page is slow" });
    const c = task({ definition: { outcome: "o", acceptance: ["login works"], deliverableForm: "f" } });
    const d = task({ output: { body: "LOGIN fixed" } });
    const e = task({ title: "other" });

    expect(searchTasks([a, b, c, d, e], "login").map((t) => t.id).sort()).toEqual([a.id, b.id, c.id, d.id].sort());
  });

  it("finds by identifier, label and project", () => {
    const a = task({ identifier: "EX-42", labels: ["from-chief-of-staff"], project: "swarm-board" });

    expect(searchTasks([a], "ex-42")).toHaveLength(1);
    expect(searchTasks([a], "chief")).toHaveLength(1);
    expect(searchTasks([a], "swarm-board")).toHaveLength(1);
  });

  it("needs every word, in any order, and treats full-width letters and spaces alike", () => {
    const a = task({ title: "検索機能を足す", description: "Ticket 単位" });

    expect(searchTasks([a], "ticket 検索")).toHaveLength(1);
    expect(searchTasks([a], "ＴＩＣＫＥＴ　検索")).toHaveLength(1);
    expect(searchTasks([a], "ticket 削除")).toHaveLength(0);
  });

  it("puts title matches before body matches, then the most recently updated", () => {
    const body = task({ description: "foo", updatedAt: "2026-12-01T00:00:00Z" });
    const oldTitle = task({ title: "foo", updatedAt: "2026-01-01T00:00:00Z" });
    const newTitle = task({ title: "foo", updatedAt: "2026-06-01T00:00:00Z" });

    expect(searchTasks([body, oldTitle, newTitle], "foo").map((t) => t.id)).toEqual([newTitle.id, oldTitle.id, body.id]);
  });

  it("returns nothing for an empty query, and caps the list", () => {
    const many = Array.from({ length: 80 }, () => task({ title: "foo" }));

    expect(searchTasks(many, "  ")).toEqual([]);
    expect(searchTasks(many, "foo")).toHaveLength(30);
  });
});
