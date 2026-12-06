import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { callModel } from "../src/llm.ts";

it("passes a long Chief of Staff prompt to Claude without truncation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-long-prompt-"));
  try {
    writeFileSync(join(dir, "claude"), `#!/usr/bin/env node
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
if (process.argv.slice(2).some((arg) => Buffer.byteLength(arg) > 128 * 1024)) {
  process.stderr.write("Prompt exceeds the per-argument size limit");
  process.exit(1);
}
const input = readFileSync(0);
const text = createHash("sha256").update(input).digest("hex");
console.log(JSON.stringify({ result: text }));
`, { mode: 0o700 });
    const prompt = "長い入力\n".repeat(50_000);
    const reply = await callModel({ provider: "claude" }, prompt, null, { PATH: `${dir}:${process.env.PATH}` }, dir);
    expect(reply.text).toBe(createHash("sha256").update(prompt).digest("hex"));
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
