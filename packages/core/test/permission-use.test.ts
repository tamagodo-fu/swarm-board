// A permission the person gave is used once the guard lets the call run: it must still hold at that moment,
// and z must not look like it takes back what already ran.
import { describe, expect, it } from "vitest";
import type { Store } from "../src/types.ts";
import { ATT, backends } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const PUSH = { tool_name: "Bash", tool_input: { command: "git push origin main" } };

async function allowed(s: Store) {
  const org = await s.createOrg({ key: "EX", name: "Example" });
  const t = await s.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, state: "Todo" });
  const { run } = await s.claimTask(t.id, { agent: "codex" });
  const ask = await s.openAsk(t.id, { agent: "codex", kind: "permission", payload: PUSH, runId: run.id });
  await s.act(t.id, "go", { askId: ask.id });
  return { org, t, ask, run };
}

describe.each(backends)("using a permission ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("is allowed while the grant for exactly that content holds, and is recorded on the task", async () => {
    const s = await b.open();
    const { t, ask, run } = await allowed(s);

    expect((await s.usePermission(t.id, PUSH, { agent: "codex", askId: ask.id, runId: run.id })).ok).toBe(true);
    const used = (await s.listEvents(t.id)).filter((e) => e.type === "permission_used");
    expect(used).toHaveLength(1);
    expect(used[0]!.data).toMatchObject({ askId: ask.id });
  });

  it_("is refused once the person moved the task to Done, though the ask still reads allowed", async () => {
    const s = await b.open();
    const { t, ask } = await allowed(s);
    await s.move(t.id, "Done");

    expect((await s.getAsk(ask.id))!.status).toBe("allowed");
    expect(await s.usePermission(t.id, PUSH, { agent: "codex", askId: ask.id })).toMatchObject({ ok: false, reason: "revoked" });
    expect((await s.listEvents(t.id)).some((e) => e.type === "permission_used")).toBe(false);
  });

  it_("is refused for other content", async () => {
    const s = await b.open();
    const { t } = await allowed(s);
    const other = { tool_name: "Bash", tool_input: { command: "git push origin release" } };
    expect(await s.usePermission(t.id, other, { agent: "codex" })).toMatchObject({ ok: false, reason: "content_changed" });
  });

  it_("an allow the guard has not used yet can be undone", async () => {
    const s = await b.open();
    const { org, t, ask } = await allowed(s);
    await s.undo(org.id);
    expect((await s.getAsk(ask.id))!.status).toBe("open");
    expect((await s.checkGrant(t.id, "permission", PUSH)).ok).toBe(false);
  });

  it_("an allow the guard already used cannot be undone", async () => {
    const s = await b.open();
    const { org, t, ask } = await allowed(s);
    await s.usePermission(t.id, PUSH, { agent: "codex", askId: ask.id });

    await expect(s.undo(org.id)).rejects.toThrow(/already/);
    expect((await s.getAsk(ask.id))!.status).toBe("allowed");
  });
});
