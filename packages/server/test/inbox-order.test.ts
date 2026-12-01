import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeChiefOfStaffOrder } from "@swarm-board/cli";
import { DEF, SRC, makeApp } from "./support.ts";

let t: Awaited<ReturnType<typeof makeApp>>;
afterEach(() => t.cleanup());

describe("the Inbox in the Chief of Staff's order", () => {
  it("serves it in the order the Chief of Staff keeps, when it arranges the Inbox", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "sb-server-order-"));
    t = await makeApp({ stateDir });
    const org = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(org.id, { title: "A", attachments: SRC, definition: DEF });
    const b = await t.store.createTask(org.id, { title: "B", attachments: SRC, definition: DEF });
    const order = async () => (await t.call("GET", "/api/orgs/EX/inbox")).body.map((i: { task: { identifier: string } }) => i.task.identifier);
    expect(await order()).toEqual([a.identifier, b.identifier]);

    writeChiefOfStaffOrder(stateDir, "EX", { order: [b.identifier, a.identifier], arranged: true });

    expect(await order()).toEqual([b.identifier, a.identifier]);
  });
});
