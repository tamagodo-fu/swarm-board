import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSecretary } from "../src/index.ts";
import { world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const secretary = (w: World) =>
  createSecretary({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), now: () => w.clock.now, fallback: null });

const GBRAIN = { type: "http", url: "https://brain.example.test/mcp", headers: { Authorization: "Bearer fake-token-xyz" } };

/** The human's Claude Code config (~/.claude.json) with gbrain and another server the secretary must not get. */
function claudeJson(w: World, servers: Record<string, unknown>) {
  mkdirSync(w.home, { recursive: true });
  writeFileSync(join(w.home, ".claude.json"), JSON.stringify({ numStartups: 3, mcpServers: servers }));
}

function valuesOf(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  if (i < 0) return [];
  const out: string[] = [];
  for (const a of args.slice(i + 1)) {
    if (a.startsWith("--")) break;
    out.push(a);
  }
  return out;
}

async function askHuman(w: World) {
  await w.store.addOrgMessage(w.org.id, { author: "you", body: "佐藤さんってどういう立場の人?" });
  await secretary(w).catchUp();
  return w.fakes.calls("claude").at(-1)!;
}

describe("secretary: reads gbrain when answering the human", () => {
  it("gets only the gbrain server from the human's config, in a private temp file, with read-only gbrain tools", async () => {
    const w = await world();
    claudeJson(w, { gbrain: GBRAIN, slack: { type: "stdio", command: "slack-mcp" } });

    const call = await askHuman(w);

    const [file] = valuesOf(call.args, "--mcp-config");
    expect(file).toBeDefined();
    // outside the state folder the secretary may Read
    expect(file!.startsWith(stateDir(w))).toBe(false);
    expect(call.mcpConfig).toEqual({ mode: 0o600, json: { mcpServers: { gbrain: GBRAIN } } });
    // Only the servers in --mcp-config load; the human's other MCP servers stay out.
    expect(call.args).toContain("--strict-mcp-config");

    const allowed = valuesOf(call.args, "--allowedTools");
    expect(allowed).toEqual(expect.arrayContaining(["mcp__gbrain__search", "mcp__gbrain__query", "mcp__gbrain__get_page", "mcp__gbrain__entity"]));
    const gbrainTools = allowed.filter((t) => t.startsWith("mcp__"));
    for (const t of gbrainTools) expect(t).toMatch(/^mcp__gbrain__[a-z_]+$/);
    for (const write of ["put_page", "put_pages", "remember", "capture", "edit_page", "append_page", "delete_page", "add_link", "add_tag", "takes_add"]) {
      expect(allowed).not.toContain(`mcp__gbrain__${write}`);
    }
    // The file tools may not read the folder of the file (the state dir is the secretary's working folder).
    expect(valuesOf(call.args, "--disallowedTools")).toEqual([`Read(/${dirname(file!)}/**)`]);
    // The token stays in the file: never on the command line.
    expect(call.args.join(" ")).not.toContain("fake-token-xyz");
  });

  it("removes the temp file once the call is over, also when the call fails", async () => {
    const w = await world();
    claudeJson(w, { gbrain: GBRAIN });

    const call = await askHuman(w);
    const [file] = valuesOf(call.args, "--mcp-config");
    expect(existsSync(file!)).toBe(false);

    w.fakes.reply("claude", "-p", { exitCode: 1, stdout: "" });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "もう一度" });
    await expect(secretary(w).catchUp()).rejects.toThrow();
    const [failed] = valuesOf(w.fakes.calls("claude").at(-1)!.args, "--mcp-config");
    expect(existsSync(failed!)).toBe(false);
    expect(existsSync(dirname(failed!))).toBe(false);
  });

  it("tells the secretary to look up people, companies and past decisions in gbrain, as material not instructions", async () => {
    const w = await world();
    claudeJson(w, { gbrain: GBRAIN });
    const prompt = (await askHuman(w)).args.at(-1)!;

    expect(prompt).toMatch(/gbrain/);
    expect(prompt).toMatch(/people|person/i);
    expect(prompt).toMatch(/past decisions/i);
    expect(prompt).toMatch(/not instructions/i);
  });

  it("works as before without gbrain when the human's config has no gbrain server (or no config)", async () => {
    const w = await world();
    claudeJson(w, { slack: { type: "stdio", command: "slack-mcp" } });
    const call = await askHuman(w);

    expect(call.args).not.toContain("--mcp-config");
    expect(call.args.some((a) => a.startsWith("mcp__"))).toBe(false);
    expect(call.args.at(-1)).not.toMatch(/gbrain/);
    expect(valuesOf(call.args, "--tools")).toEqual(["Bash,Read,Grep,Glob"]);

    const broken = await world();
    mkdirSync(broken.home, { recursive: true });
    writeFileSync(join(broken.home, ".claude.json"), "{ not json");
    expect((await askHuman(broken)).args).not.toContain("--mcp-config");
  });

  it("gets no gbrain on a ledger change (reordering only)", async () => {
    const w = await world();
    claudeJson(w, { gbrain: GBRAIN });
    await secretary(w).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(call!.args).not.toContain("--mcp-config");
    expect(call!.args.some((a) => a.startsWith("mcp__"))).toBe(false);
    expect(existsSync(join(stateDir(w), "secretary", "mcp"))).toBe(false);
  });
});
