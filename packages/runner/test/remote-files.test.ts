// The runner of a machine whose ledger is on another (`runner.only`, SWARM_BOARD_DB=ssh://<host>): what its agents
// attach to their outputs is served by the server over there, and the files the person attached over there are
// listed in its agents' prompts. So it sends the one and fetches the other on every tick.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRemoteFiles } from "../src/remote-files.ts";

const calls = () => {
  const made: Array<{ bin: string; args: string[] }> = [];
  const run = async (bin: string, args: string[]) => {
    made.push({ bin, args });
    return "";
  };
  return { made, run };
};

describe("files between two machines that share a ledger", () => {
  it("sends this machine's artifacts there and fetches the task files from there, over the ledger's ssh link", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "sb-remote-files-"));
    const { made, run } = calls();
    const files = createRemoteFiles({ host: "me@board-host", stateDir, remoteStateDir: ".local/state/swarm-board", run, onAlert: () => undefined });

    await files.sync();

    expect(made.map((c) => c.bin)).toEqual(["rsync", "rsync"]);
    const [push, pull] = made.map((c) => c.args);
    expect(push!.slice(-2)).toEqual([`${stateDir}/artifacts/`, "me@board-host:.local/state/swarm-board/artifacts/"]);
    expect(pull!.slice(-2)).toEqual(["me@board-host:.local/state/swarm-board/files/", `${stateDir}/files/`]);
    // Never deletes on either side, and goes over the same shared connection as the ledger.
    for (const args of [push!, pull!]) {
      expect(args).not.toContain("--delete");
      expect(args.join(" ")).toContain("ControlPath=");
    }
    expect(existsSync(join(stateDir, "artifacts"))).toBe(true);
  });

  it("tells, and goes on, when the other machine cannot be reached", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "sb-remote-files-"));
    const alerts: string[] = [];
    const files = createRemoteFiles({
      host: "board-host",
      stateDir,
      run: async () => {
        throw new Error("ssh: connect to host board-host: Operation timed out");
      },
      onAlert: (m) => alerts.push(m),
    });

    await expect(files.sync()).resolves.toBeUndefined();
    expect(alerts.join("\n")).toContain("timed out");
  });
});
