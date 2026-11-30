// tools.json `delivery`: which approvals send.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Output } from "@swarm-board/core";
import { deliveryProblems, sendsOnApprovalFor } from "../src/delivery.ts";

const root = mkdtempSync(join(tmpdir(), "sb-delivery-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
/** What the settings in `tools` (null: no file) say about `output`. */
function sends(tools: unknown, output: Partial<Output> = {}, connect: string[] = []): boolean {
  const dir = join(root, String(n++));
  mkdirSync(join(dir, "orgs", "ex"), { recursive: true });
  mkdirSync(join(dir, "state", "slack"), { recursive: true });
  if (tools !== null) writeFileSync(join(dir, "orgs", "ex", "tools.json"), typeof tools === "string" ? tools : JSON.stringify(tools));
  writeFileSync(join(dir, "state", "slack", "connect.json"), JSON.stringify(connect));
  const env = { SWARM_BOARD_ORGS_DIR: join(dir, "orgs"), SWARM_BOARD_STATE_DIR: join(dir, "state") };
  return sendsOnApprovalFor(env)("EX", { body: "b", send: "post it", ...output });
}

const DRAFT_EXTERNAL = {
  internalDomains: ["example.com"],
  delivery: { afterApproval: "send", byKind: { "email-external": "draft", "slack-external": "draft" } },
};

describe("delivery settings", () => {
  it("sends as before where nothing is set, and follows afterApproval", () => {
    expect(sends(null)).toBe(true);
    expect(sends({ internalDomains: [] })).toBe(true);
    expect(sends({ delivery: { afterApproval: "draft" } })).toBe(false);
    expect(sends({ delivery: { afterApproval: "send" } })).toBe(true);
  });

  it("byKind wins over the default; a send with no kind is 'other'", () => {
    const tools = { delivery: { afterApproval: "draft", byKind: { github: "send" } } };
    expect(sends(tools, { sendKind: "github" })).toBe(true);
    expect(sends(tools)).toBe(false);
    expect(sends({ delivery: { afterApproval: "send", byKind: { other: "draft" } } })).toBe(false);
  });

  it("an address outside internalDomains counts as external, whatever the agent called it", () => {
    expect(sends(DRAFT_EXTERNAL, { sendKind: "email-internal", send: "mail a@example.com: hello" })).toBe(true);
    expect(sends(DRAFT_EXTERNAL, { sendKind: "email-internal", send: "mail a@partner.test: hello" })).toBe(false);
    expect(sends(DRAFT_EXTERNAL, { to: "a@partner.test", send: "mail the reply" })).toBe(false);
    // calling it something else does not skip the check
    expect(sends(DRAFT_EXTERNAL, { sendKind: "github", send: "mail a@partner.test: hello" })).toBe(false);
    expect(sends(DRAFT_EXTERNAL, { sendKind: "slack-internal", send: "mail a@partner.test, also C0123456789" })).toBe(false);
  });

  it("a Slack Connect channel counts as external", () => {
    const send = "post to C0123456789: hello";
    expect(sends(DRAFT_EXTERNAL, { sendKind: "slack-internal", send })).toBe(true);
    expect(sends(DRAFT_EXTERNAL, { sendKind: "slack-internal", send }, ["C0123456789"])).toBe(false);
    expect(sends(DRAFT_EXTERNAL, { sendKind: "github", send }, ["C0123456789"])).toBe(false);
    expect(sends(DRAFT_EXTERNAL, { sendKind: "slack-internal", send: "#partner-room: CHANGELOG updated" })).toBe(false);
    // a channel only named by words cannot be checked
    expect(sends(DRAFT_EXTERNAL, { sendKind: "slack-internal", send: "post to #general: hello" })).toBe(false);
  });

  it("settings that cannot be read send nothing", () => {
    expect(sends("{ broken")).toBe(false);
    expect(sends({ delivery: { afterApproval: "sennd" } })).toBe(false);
    for (const wrong of [{ afterAproval: "draft" }, { byKnd: {} }, { byKind: { "email-extrenal": "draft" } }, [], { byKind: "draft" }]) {
      expect(sends({ delivery: wrong }), JSON.stringify(wrong)).toBe(false);
    }
    expect(deliveryProblems({ afterApproval: "sennd", byKind: { fax: "send" } })).toHaveLength(2);
    expect(deliveryProblems({ afterApproval: "draft", byKind: { github: "send" } })).toEqual([]);
  });
});
