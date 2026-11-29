import { describe, expect, it } from "vitest";
import { foldMarkdown, leadOf, linkLabel } from "../src/review-model.ts";

describe("short names for links", () => {
  it("names the service, else the host", () => {
    expect(linkLabel("https://mail.google.com/mail/u/0/#inbox/abc")).toBe("Gmail");
    expect(linkLabel("https://example.slack.com/archives/C1/p1")).toBe("Slack");
    expect(linkLabel("https://github.com/o/r/pull/1")).toBe("GitHub");
    expect(linkLabel("https://docs.google.com/document/d/1")).toBe("Google Docs");
    expect(linkLabel("https://www.example.com/a/b")).toBe("example.com");
    expect(linkLabel("not a url")).toBe("リンク");
  });
});

describe("the first point of an output", () => {
  it("takes a plain first heading out of the body", () => {
    expect(leadOf("\n# 提案: 自動の返信にする\n\n本文")).toEqual({ lead: "提案: 自動の返信にする", rest: "本文" });
  });

  it("keeps the line in the body when the lead would lose something (a link, emphasis)", () => {
    expect(leadOf("[資料](https://example.com/a) を **直しました**\n次")).toEqual({
      lead: "資料 を 直しました",
      rest: "[資料](https://example.com/a) を **直しました**\n次",
    });
  });

  it("has no lead when the body starts with a table or code", () => {
    expect(leadOf("| a |\n|---|").lead).toBe("");
    expect(leadOf("```\nx\n```").lead).toBe("");
    expect(leadOf("")).toEqual({ lead: "", rest: "" });
  });
});

describe("folding long Markdown", () => {
  it("leaves a short text whole", () => {
    expect(foldMarkdown("1\n2\n3")).toEqual({ preview: "1\n2\n3", hidden: 0, isFolded: false });
  });

  it("stops before the next heading", () => {
    const body = ["前置き", "", "## 次", ...Array.from({ length: 10 }, (_, i) => `- ${i}`)].join("\n");
    expect(foldMarkdown(body)).toEqual({ preview: "前置き", hidden: 11, isFolded: true });
  });

  it("stops after a few lines and closes a code fence it cut", () => {
    const body = ["```", ...Array.from({ length: 20 }, (_, i) => `l${i}`), "```"].join("\n");
    const f = foldMarkdown(body);
    expect(f.preview).toBe("```\nl0\nl1\nl2\nl3\nl4\n```");
    expect(f.isFolded).toBe(true);
  });

  it("cuts one very long paragraph at a sentence end", () => {
    const f = foldMarkdown("これは長い文です。".repeat(100));
    expect(f.isFolded).toBe(true);
    expect(f.preview.length).toBeLessThanOrEqual(401);
    expect(f.preview.endsWith("。…")).toBe(true);
  });
});
