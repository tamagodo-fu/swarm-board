// A review whose output names a send, in the owner's DM: the button follows the org's setting.
import { describe, expect, it } from "vitest";
import { button, ME, setup, working } from "./support.ts";

async function review(sends: boolean) {
  const w = await setup({}, { sendsOnApproval: () => sends });
  const t = await working(w.store, w.org.id, "review");
  await w.store.submitForReview(t.id, "claude-code", { output: { to: "PR #1", body: "draft", send: "submit the pending review" } });
  await w.inbox.sync();
  const shown = w.slack.posted[0]!;
  return { ...w, id: t.id, shown };
}
const said = (posted: unknown[]) => JSON.stringify(posted.slice(1));

describe("approving a send from the DM", () => {
  it("send setting: the agent sends, and nothing asks the owner to", async () => {
    const w = await review(true);
    expect(JSON.stringify(w.shown.blocks)).toContain("承認して送る");
    await w.inbox.handleAction({ user: ME, ...button(w.shown.blocks, "sb_go") });
    expect((await w.store.getTask(w.id))!.state.name).toBe("In Progress");
    expect(said(w.slack.posted)).not.toContain("自分で送ってください");
  });

  it("draft setting: Done, with what the owner has to send", async () => {
    const w = await review(false);
    await w.inbox.handleAction({ user: ME, ...button(w.shown.blocks, "sb_go") });
    expect((await w.store.getTask(w.id))!.state.name).toBe("Done");
    expect(said(w.slack.posted)).toContain("自分で送ってください");
    expect(said(w.slack.posted)).toContain("submit the pending review");
  });

  it("approved without sending on the screen: the DM says it too", async () => {
    const w = await review(true);
    await w.store.act(w.id, "go", { send: false });
    await w.inbox.sync();
    expect(said(w.slack.posted)).toContain("submit the pending review");
  });
});
