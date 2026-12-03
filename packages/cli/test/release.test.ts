import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bumpRepo, releaseNotes } from "../../../scripts/release.ts";

const CHANGELOG = `# 変更履歴

## 未リリース

- 新しい機能です。

## 0.2.3(2026-11-29)

- 前の直しです。
`;

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "release-"));
  mkdirSync(join(root, "packages/core/src"), { recursive: true });
  mkdirSync(join(root, "packages/mcp/src"), { recursive: true });
  writeFileSync(join(root, "CHANGELOG.md"), CHANGELOG);
  writeFileSync(join(root, "README.md"), "[![version](https://img.shields.io/badge/version-0.2.3-informational.svg)](CHANGELOG.md)\n");
  writeFileSync(join(root, "packages/core/package.json"), JSON.stringify({ name: "core", version: "0.2.3" }, null, 2) + "\n");
  writeFileSync(join(root, "packages/mcp/package.json"), JSON.stringify({ name: "mcp", version: "0.2.3" }, null, 2) + "\n");
  writeFileSync(join(root, "packages/mcp/src/index.ts"), 'new McpServer({ name: "swarm-board", version: "0.2.3" });\n');
  return root;
}

describe("release", () => {
  it("bumps every version and turns the unreleased section into the new version", () => {
    const root = fixture();
    bumpRepo(root, "0.3.0", "2026-12-02");
    expect(JSON.parse(readFileSync(join(root, "packages/core/package.json"), "utf8")).version).toBe("0.3.0");
    expect(JSON.parse(readFileSync(join(root, "packages/mcp/package.json"), "utf8")).version).toBe("0.3.0");
    expect(readFileSync(join(root, "packages/mcp/src/index.ts"), "utf8")).toContain('version: "0.3.0"');
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain("version-0.3.0-");
    const log = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    expect(log).toContain("## 未リリース\n\n## 0.3.0(2026-12-02)\n\n- 新しい機能です。");
    expect(log).toContain("## 0.2.3(2026-11-29)");
  });

  it("refuses to release when nothing is unreleased", () => {
    const root = fixture();
    writeFileSync(join(root, "CHANGELOG.md"), "## 未リリース\n\n## 0.2.3(2026-11-29)\n\n- x\n");
    expect(() => bumpRepo(root, "0.3.0", "2026-12-02")).toThrow(/未リリース/);
  });

  it("extracts the notes of one version", () => {
    const log = "## 未リリース\n\n## 0.3.0(2026-12-02)\n\n- 新しい機能です。\n\n## 0.2.3(2026-11-29)\n\n- 前の直しです。\n";
    expect(releaseNotes(log, "0.3.0")).toBe("- 新しい機能です。");
    expect(() => releaseNotes(log, "9.9.9")).toThrow();
  });
});
