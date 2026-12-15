// `sb init`: sets up the first org of a new user. It checks what swarm-board needs, writes orgs/<key>/ with the
// values the person gave, creates the org in the ledger and prints what to do next. It never touches shell
// config, launchd, Slack or the intake settings.
import { accessSync, constants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SwarmBoardError } from "@swarm-board/core";
import * as ops from "./ops.ts";
import { DEFAULT_DB, ledgerFromEnv } from "./open.ts";

/** Where repositories are looked for when tools.json has no `projectRoots` (the runner uses the same). */
export const DEFAULT_PROJECT_ROOTS: readonly string[] = ["~/src"];

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const MIN_NODE = [22, 18] as const;
/** Agent name in tools.json → the CLI that runs it. */
const AGENT_CLI: Record<string, string> = { "claude-code": "claude", codex: "codex", grok: "cursor-agent", "cursor-carbon": "cursor-agent", "cursor-neon": "cursor-agent", "copilot-carbon": "copilot", "copilot-neon": "copilot" };
const DEFAULT_AGENT = "claude-code";
const DOMAIN_HELP = "空なら、本人のメールのドメインが社内とみなされます";

export interface InitIo {
  env: Record<string, string | undefined>;
  stdout: (s: string) => void;
  /** One question, one line back. Absent when nobody can answer (not a terminal). */
  ask?: (question: string) => Promise<string>;
  /** Default: this process's version. */
  nodeVersion?: string;
}

export interface InitInput {
  yes?: boolean;
  force?: boolean;
  key?: string;
  name?: string;
  agents?: string[];
  internalDomains?: string[];
  projectRoots?: string[];
  orgsDir?: string;
}

const invalid = (message: string) => new SwarmBoardError("validation", message);

function onPath(env: InitIo["env"], name: string): boolean {
  return (env.PATH ?? "").split(delimiter).some((dir) => {
    if (!dir) return false;
    try {
      const file = join(dir, name);
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

/** What is there and what is not. Only an old Node stops `sb init`; the rest is listed with its reason. */
export function preflight(env: InitIo["env"], nodeVersion: string) {
  const [major = 0, minor = 0] = nodeVersion.split(".").map(Number);
  const nodeOk = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  const missing: string[] = [];
  if (!nodeOk) missing.push(`Node ${MIN_NODE.join(".")} 以上(今は ${nodeVersion}): .ts を直接実行します`);
  if (!onPath(env, "herdr")) missing.push("herdr: runner が agent を pane で動かします");
  if (!onPath(env, "claude")) missing.push("claude: agent・Chief of Staff・triage が Claude Code を使います");
  if (env.ANTHROPIC_API_KEY) missing.push("ANTHROPIC_API_KEY を外すこと: 設定されていると runner は agent を起動しません(API への課金を防ぐため)");
  const usable = ["codex", "cursor-agent", "gh"].filter((c) => onPath(env, c));
  const agents = Object.keys(AGENT_CLI).filter((a) => onPath(env, AGENT_CLI[a]!));
  return { nodeOk, missing, usable, agents };
}

const splitList = (values: readonly string[]) => [...new Set(values.flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean))];

/** The flag's values, else the person's answer, else the default. */
async function listValue(io: InitIo, input: InitInput, given: string[] | undefined, question: string, fallback: readonly string[]): Promise<string[]> {
  const from = given ?? (input.yes ? [] : [await io.ask!(question)]);
  const values = splitList(from);
  return values.length ? values : [...fallback];
}

const INSTRUCTIONS = (name: string) => `# ${name} の作法

この Org で動く agent が守ること。runner がタスクを起動する時に、この文書を agent に渡す。

- 外に届くもの(メール・チャット・公開・削除・課金)は、送る前に必ず output としてレビューに出す。
- 送る文面は、届く形のまま一字一句 output に載せる。
- 本人に聞きたいことは pane の中で聞かず、ask にする。
- 根拠にした資料は、タスクの添付に URL と 1 文の引用で残す。
`;

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

function nextSteps(env: InitIo["env"], o: { key: string; orgsDir: string; orgDir: string }): string[] {
  // The Postgres URL carries a password: it is named, never printed.
  const db =
    ledgerFromEnv(env).kind === "postgres"
      ? `# DB は、設定済みの ${env.SWARM_BOARD_DATABASE_URL ? "SWARM_BOARD_DATABASE_URL" : "SWARM_BOARD_DB"}(Postgres)を使います`
      : `export SWARM_BOARD_DB=${quote(env.SWARM_BOARD_DB ? resolve(env.SWARM_BOARD_DB) : DEFAULT_DB)}`;
  return [
    "",
    "次にやること",
    "",
    "1. 環境変数を設定する(シェルの設定ファイルには書いていません):",
    db,
    `export SWARM_BOARD_ORGS_DIR=${quote(o.orgsDir)}`,
    `export SWARM_BOARD_AGENT_GUIDE=${quote(join(REPO, ".agents/skills/swarm-board-work/SKILL.md"))}`,
    "",
    "2. 画面をビルドして、server を起動する(http://127.0.0.1:4517):",
    `pnpm -C ${quote(resolve(REPO))} --filter @swarm-board/web build`,
    `node ${quote(join(REPO, "packages/server/src/main.ts"))}`,
    "",
    "3. 別の端末で、同じ環境変数を設定して runner を起動する:",
    `node ${quote(join(REPO, "packages/runner/bin/sb-runner.ts"))} --org ${o.key}`,
    "",
    `必要になったら ${join(o.orgDir, "tools.json")} に足す(sb init は設定しません):`,
    "- delivery(承認の後に agent が送るか。新しい Org は draft = 送らず自分で送る): README の「外への送信」",
    "- slackIntake(Slack の取り込み)・intake(Gmail などの取り込み元): docs/intake-sources.md",
    "- Slack の bot: docs/slack-app-setup.md",
  ];
}

export async function init(ctx: ops.OpsContext, io: InitIo, input: InitInput) {
  if (!input.yes && !io.ask) throw invalid("no terminal to ask on; pass --yes with --key (and the other flags)");
  if (input.yes && !input.key) throw invalid("--yes needs --key");
  const checks = preflight(io.env, io.nodeVersion ?? process.versions.node);
  io.stdout(
    [
      "前提の確認",
      ...(checks.missing.length ? ["足りないもの:", ...checks.missing.map((m) => `- ${m}`)] : ["必要なものはそろっています"]),
      ...checks.usable.map((c) => `- ${c}: 使える`),
      "",
    ].join("\n") + "\n",
  );
  if (!checks.nodeOk) throw invalid(`Node ${MIN_NODE.join(".")} or newer is required`);

  const key = (input.key ?? (await io.ask!("Org のキー(英大文字と数字、10 文字まで。例 ACME): "))).trim();
  // The same rule the ledger has: checked here so that nothing is written for a key it would refuse.
  if (!/^[A-Z][A-Z0-9]{0,9}$/.test(key)) throw invalid(`org key must be 1-10 uppercase letters/digits, got "${key}"`);
  const orgsDir = resolve(input.orgsDir || io.env.SWARM_BOARD_ORGS_DIR || join(REPO, "orgs"));
  const orgDir = join(orgsDir, key.toLowerCase());
  if (existsSync(orgDir) && !input.force) throw invalid(`${orgDir} already exists; nothing was changed (--force overwrites its instructions.md and tools.json)`);

  const name = (input.name ?? (input.yes ? "" : await io.ask!(`表示名(空なら ${key}): `))).trim() || key;
  const found = checks.agents.length ? checks.agents.join(", ") : "見つかりません";
  const agents = await listValue(io, input, input.agents, `使う agent(見つかった CLI: ${found}。カンマ区切り。空なら ${DEFAULT_AGENT}): `, [DEFAULT_AGENT]);
  const unknown = agents.filter((a) => !AGENT_CLI[a]);
  if (unknown.length) throw invalid(`unknown agent ${unknown.join(", ")} (one of ${Object.keys(AGENT_CLI).join(", ")})`);
  const internalDomains = await listValue(io, input, input.internalDomains, `社内のメールドメイン(カンマ区切り。例 example.com。${DOMAIN_HELP}): `, []);
  const projectRoots = await listValue(io, input, input.projectRoots, `リポジトリを置くフォルダ(カンマ区切り。空なら ${DEFAULT_PROJECT_ROOTS.join(", ")}): `, DEFAULT_PROJECT_ROOTS);

  mkdirSync(join(orgDir, "context"), { recursive: true });
  writeFileSync(join(orgDir, "instructions.md"), INSTRUCTIONS(name));
  writeFileSync(join(orgDir, "tools.json"), `${JSON.stringify({ internalDomains, projectRoots, runner: { agents }, delivery: { afterApproval: "draft" } }, null, 2)}\n`);
  const existing = (await ops.listOrgs(ctx)).find((o) => o.key === key);
  const org = existing ?? (await ops.createOrg(ctx, { key, name }));

  const missingCli = agents.filter((a) => !checks.agents.includes(a));
  io.stdout(
    [
      `Org の設定を書きました: ${orgDir}`,
      existing ? `DB には ${key}(${org.name})がすでにあるので、作っていません` : `DB に Org を作りました: ${key}(${org.name})`,
      ...(internalDomains.length ? [] : [`社内のメールドメインは未設定です。${DOMAIN_HELP}`]),
      ...(missingCli.length ? [`CLI が見つからない agent があります: ${missingCli.join(", ")}`] : []),
      `タスクの project は、${projectRoots.join(" か ")} の下の同じ名前のフォルダで動きます`,
      ...nextSteps(io.env, { key, orgsDir, orgDir }),
    ].join("\n") + "\n",
  );
  return { org, orgDir, created: !existing, missing: checks.missing };
}
