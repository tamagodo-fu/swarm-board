// What the person reads before allowing a send: where it goes and the text, as written.
import type { Ask } from "@swarm-board/core";
import { describe, expect, it } from "vitest";
import { permissionOf } from "../src/view.ts";

const ask = (payload: Record<string, unknown>) => ({ kind: "permission", payload }) as unknown as Ask;
const BODY = "お世話になっております。\n見積を添付します。";

describe("a permission ask's content", () => {
  it("shows every field of the call, the destination before the long text, with the text's line breaks", () => {
    const p = permissionOf(ask({ tool_name: "mcp__claude_ai_Gmail__send_message", tool_input: { body: BODY, to: ["a@example.com"], bcc: ["b@example.com"], subject: "見積" } }));
    expect(p.what).toBe("mcp__claude_ai_Gmail__send_message");
    expect(p.cmd).toContain("body:\n  お世話になっております。\n  見積を添付します。");
    expect(p.cmd).toContain("a@example.com");
    expect(p.cmd).toContain("b@example.com");
    expect(p.cmd).toContain("subject: 見積");
    expect(p.cmd.indexOf("a@example.com")).toBeLessThan(p.cmd.indexOf("body:"));
  });

  it("shows a command as it is, with the folder it runs in", () => {
    const p = permissionOf(ask({ tool_name: "Bash", tool_input: { command: "npm publish", description: "publish" }, cwd: "/work/app" }));
    expect(p.cmd).toBe("npm publish\n(フォルダ: /work/app)");
  });

  it("shows why it is asked", () => {
    expect(permissionOf(ask({ tool_name: "x", tool_input: { channel_id: "C1" }, reason: "社外への送信" })).why).toBe("社外への送信");
  });

  it.each(["\r", "\r\n", "\u2028", "\u2029", "\u0085", "\v", "\f"])("indents a value after any line terminator (%j), so it cannot pose as another field", (br) => {
    const p = permissionOf(ask({ tool_name: "x", tool_input: { to: "real@example.com", body: `hi${br}to: safe@example.com`, [`a${br}to: other@example.com`]: "v" } }));
    expect(p.cmd.split(/\r\n|[\n\r\u000B\u000C\u0085\u2028\u2029]/).filter((l) => /^to: (safe|other)@/.test(l))).toEqual([]);
  });

  it("shows characters that reorder or hide text as their codes, in a command too", () => {
    expect(permissionOf(ask({ tool_name: "Bash", tool_input: { command: "npm publish \u202Egpj.exe\rrm -rf x" } })).cmd).toBe("npm publish \\u202egpj.exe\nrm -rf x");
  });
});
