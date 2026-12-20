import { describe, expect, it } from "vitest";
import type { Task } from "@swarm-board/core";
import { readPiText } from "../src/local-pi.ts";
import { localRequest, runLocalText } from "../src/local-text.ts";

const task = {
  title: "次の文章を要約して", description: "水曜の会議を木曜に変更します。", estimate: 1,
  attachments: [], labels: [], children: [], relations: [], premises: [],
} as unknown as Task;

describe("local text", () => {
  it("accepts only bounded text transformations, not a short title alone", () => {
    for (const title of ["次の文章を要約して", "英訳", "以下の文を敬語に直して", "Translate to Japanese"]) {
      expect(localRequest({ ...task, title })).toContain(task.description);
    }
    for (const patch of [
      { title: "要約してメールを送って" }, { title: "調査して要約" }, { description: "" },
      { description: "https://example.org" }, { description: "文".repeat(2001) }, { estimate: 2 },
      { attachments: [{}] }, { labels: ["kind=schedule"] }, { delegate: "codex" }, { project: "repo" },
      { definition: { outcome: "要約", acceptance: ["投稿する"], deliverableForm: "テキスト" } },
    ]) expect(localRequest({ ...task, ...patch } as Task)).toBeNull();
  });
  it("handles inline text and formatting without losing instructions", () => {
    expect(localRequest({ ...task, title: "英訳して：明日は休業です。", description: "" })).toContain("明日は休業です。");
    expect(localRequest({ ...task, title: "この文章を箇条書きにして" })).toContain(task.description);
    expect(localRequest({ ...task, title: "原文を3行で要約してください" })).toContain("3行");
    expect(localRequest({ ...task, title: "英訳して：例文" })).toBeNull();
    expect(localRequest({ ...task, title: "次のファイルを英訳" })).toBeNull();
    expect(localRequest({ ...task, title: "英訳：添付のファイルを送信", description: "" })).toBeNull();
  });

  it("does not launch a remote model", async () => {
    await expect(runLocalText("x", "example:cloud")).rejects.toThrow("invalid local model");
  });
});

describe("Pi session output", () => {
  const model = "example";
  const reply = {
    role: "assistant",
    model,
    provider: "swarm-local-ollama",
    stopReason: "stop",
    content: [{ type: "thinking", thinking: "private reasoning" }, { type: "text", text: "answer" }],
  };
  const end = (message: object) => JSON.stringify([{ role: "user" }, message]);

  it("takes only the completed assistant text", () => {
    expect(readPiText(end(reply), model)).toBe("answer");
  });

  it.each(["length", "toolUse", "aborted", "error"])("rejects a %s stop", stopReason => {
    expect(() => readPiText(end({ ...reply, stopReason }), model)).toThrow("incomplete local reply");
  });

  it("rejects a different provider, a tool call and an unfinished stream", () => {
    for (const output of [
      end({ ...reply, provider: "unexpected" }),
      end({ ...reply, content: [...reply.content, { type: "toolCall", name: "bash" }] }),
      JSON.stringify([{ role: "toolResult" }, reply]),
      JSON.stringify([{ role: "user" }]),
      "invalid JSON",
    ]) expect(() => readPiText(output, model)).toThrow("incomplete local reply");
  });
});
