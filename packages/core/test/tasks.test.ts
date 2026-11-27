import { describe, expect, it } from "vitest";
import { backends } from "./support/backends.ts";

describe.each(backends)("tasks ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("numbers tasks per org as <org key>-<n>", async () => {
    const s = await b.open();
    const ex = await s.createOrg({ key: "EX", name: "Example" });
    const per = await s.createOrg({ key: "PER", name: "Personal" });
    const a = await s.createTask(ex.id, { title: "a" });
    const p = await s.createTask(per.id, { title: "p" });
    const c = await s.createTask(ex.id, { title: "c" });
    expect([a.identifier, c.identifier, p.identifier]).toEqual(["EX-1", "EX-2", "PER-1"]);
    expect(c.number).toBe(2);
    expect(a.state).toEqual({ name: "Triage", type: "triage" });
    expect((await s.getTask("EX-2"))?.id).toBe(c.id);
  });
});
