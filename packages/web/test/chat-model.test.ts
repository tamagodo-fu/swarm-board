import type { OrgMessage } from "@swarm-board/core/types";
import { describe, expect, it } from "vitest";
import { chatLines, REPLY_TIMEOUT_MS, waitingSince } from "../src/chat-model.ts";

let seq = 0;
const msg = (author: OrgMessage["author"], body: string, at: string): OrgMessage => ({ id: `m${++seq}`, orgId: "o", seq, author, body, refs: [], createdAt: at });
const t0 = "2026-11-27T06:20:00.000Z";
const plus = (ms: number) => new Date(Date.parse(t0) + ms).toISOString();

describe("the Inbox chat: your lines, the Chief of Staff's replies and its ledger reports", () => {
  it("takes the Chief of Staff's first line after yours as the reply, and a line nobody asked for as a report", () => {
    const lines = chatLines([
      msg("chief-of-staff", "EX-3 がレビュー待ちで届きました", t0),
      msg("you", "EX-8 どうなってる?", plus(1000)),
      msg("chief-of-staff", "EX-8 は In Progress です", plus(40_000)),
      msg("chief-of-staff", "EX-9 がレビュー待ちで届きました", plus(60_000)),
    ], []);
    expect(lines.map((l) => l.kind)).toEqual(["report", "you", "reply", "report"]);
  });

  it("answers two quick lines in order", () => {
    const lines = chatLines([msg("you", "a", t0), msg("you", "b", plus(1)), msg("chief-of-staff", "ra", plus(2)), msg("chief-of-staff", "rb", plus(3))], []);
    expect(lines.map((l) => [l.kind, l.answered])).toEqual([["you", true], ["you", true], ["reply", undefined], ["reply", undefined]]);
  });

  it("a line left unanswered past the timeout stays unanswered; a later Chief of Staff line is a report, not its reply", () => {
    const lines = chatLines([msg("you", "a", t0), msg("chief-of-staff", "late", plus(REPLY_TIMEOUT_MS + 1))], []);
    expect(lines.map((l) => [l.kind, l.answered])).toEqual([["you", false], ["report", undefined]]);
  });

  it("shows a line being sent (not yet saved) after the saved ones, still waiting", () => {
    const lines = chatLines([msg("you", "a", t0), msg("chief-of-staff", "ra", plus(1))], [{ body: "b", at: plus(2), failed: false }]);
    expect(lines.at(-1)).toMatchObject({ kind: "you", h: "b", sending: "sending", answered: false });
  });

  it("waits while your newest unanswered line is younger than the timeout, then gives up", () => {
    const lines = chatLines([msg("you", "a", t0)], []);
    expect(waitingSince(lines, plus(10_000))).toBe(t0);
    expect(waitingSince(lines, plus(REPLY_TIMEOUT_MS + 1))).toBeNull();
    expect(waitingSince(chatLines([msg("you", "a", t0), msg("chief-of-staff", "r", plus(1))], []), plus(2))).toBeNull();
  });

  it("does not wait on a line that failed to send", () => {
    expect(waitingSince(chatLines([], [{ body: "b", at: t0, failed: true }]), plus(1))).toBeNull();
  });
});
