import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const UNRELEASED = "## 未リリース";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** CHANGELOG.md から、1つの版の本文を取り出す(GitHub の release の説明に使う)。 */
export function releaseNotes(changelog: string, version: string): string {
  const m = new RegExp(`^## ${escapeRe(version)}(?:\\(.*\\))?\\s*$`, "m").exec(changelog);
  if (!m) throw new Error(`CHANGELOG.md に ${version} の節がありません`);
  const rest = changelog.slice(m.index + m[0].length);
  const next = rest.search(/^## /m);
  const body = (next === -1 ? rest : rest.slice(0, next)).trim();
  if (!body) throw new Error(`CHANGELOG.md の ${version} の節が空です`);
  return body;
}

/** 版を上げる: package.json 全部・MCP の版・README のバッジ・CHANGELOG の「未リリース」を新しい版に変える。 */
export function bumpRepo(root: string, version: string, date: string): void {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版は 1.2.3 の形で書いてください: ${version}`);
  const logPath = join(root, "CHANGELOG.md");
  const log = readFileSync(logPath, "utf8");
  const at = log.indexOf(UNRELEASED);
  if (at === -1) throw new Error("CHANGELOG.md に「未リリース」の節がありません");
  const after = log.slice(at + UNRELEASED.length);
  const next = after.search(/^## /m);
  const body = (next === -1 ? after : after.slice(0, next)).trim();
  if (!body) throw new Error("CHANGELOG.md の「未リリース」が空なので、リリースする内容がありません");
  if (new RegExp(`^## ${escapeRe(version)}[(\\s]`, "m").test(log)) throw new Error(`${version} は CHANGELOG.md に既にあります`);
  const tail = next === -1 ? "" : after.slice(next);
  writeFileSync(logPath, `${log.slice(0, at)}${UNRELEASED}\n\n## ${version}(${date})\n\n${body}\n\n${tail}`.replace(/\n+$/, "\n"));

  const pkgDir = join(root, "packages");
  for (const name of existsSync(pkgDir) ? readdirSync(pkgDir) : []) {
    const p = join(pkgDir, name, "package.json");
    if (!existsSync(p)) continue;
    const text = readFileSync(p, "utf8");
    writeFileSync(p, text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
  }
  const mcp = join(root, "packages/mcp/src/index.ts");
  if (existsSync(mcp)) {
    writeFileSync(mcp, readFileSync(mcp, "utf8").replace(/(name: "swarm-board", version: ")[^"]+(")/, `$1${version}$2`));
  }
  const readme = join(root, "README.md");
  writeFileSync(readme, readFileSync(readme, "utf8").replace(/(badge\/version-)[^-]+(-informational)/, `$1${version}$2`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, version] = process.argv.slice(2);
  const root = join(fileURLToPath(import.meta.url), "../..");
  try {
    if (cmd === "bump" && version) {
      bumpRepo(root, version, new Date().toISOString().slice(0, 10));
      console.log(`${version} に上げました。差分を確かめて commit し、v${version} のタグを push してください。`);
    } else if (cmd === "notes" && version) {
      console.log(releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version));
    } else {
      console.error("使い方: node scripts/release.ts bump <版> | notes <版>");
      process.exit(2);
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
