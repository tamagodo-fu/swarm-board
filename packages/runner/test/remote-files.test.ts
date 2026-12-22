// The runner of a machine whose ledger is on another (`runner.only`, SWARM_BOARD_DB=ssh://<host>): what its agents
// attach to their outputs is served by the server over there, and the files the person attached over there are
// listed in its agents' prompts. So it sends the one and fetches the other on every tick.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run as execute } from "../src/exec.ts";
import { createOrgFiles, createRemoteFiles } from "../src/remote-files.ts";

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

// The other way round: the ledgers.json here sends one org to another machine, whose own runner runs it. The person
// still looks at it here.
describe("files of an org whose ledger the table sends to another machine", () => {
  /** Two state folders; `rsync` really runs, with the other machine's name taken off its paths. */
  function machines(o: { runsHere?: boolean; tasks?: string[] } = {}) {
    const [here, there] = ["here", "there"].map((n) => mkdtempSync(join(tmpdir(), `sb-org-files-${n}-`))) as [string, string];
    const put = (root: string, path: string, text = path) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    const run = (bin: string, args: string[]) => {
      const at = args.indexOf("-e");
      const local = [...args.slice(0, at), ...args.slice(at + 2)].map((a) => a.replace(/^board-host:state\//, `${there}/`));
      return execute(bin, local, process.env);
    };
    const alerts: string[] = [];
    const files = createOrgFiles({ host: "board-host", stateDir: here, remoteStateDir: "state", key: "EX", runsHere: o.runsHere, tasks: async () => o.tasks ?? ["ex-1", "ex-2"], others: async () => ["fx-1", "fx-2"], run, onAlert: (m) => alerts.push(m) });
    const under = (root: string) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name).slice(root.length + 1)).sort();
    for (const root of [here, there]) for (const d of ["artifacts", "files", "queue"]) mkdirSync(join(root, d));
    return { here, there, put, files, alerts, under };
  }

  it("fetches the org's outputs and its start line, and sends the files attached here to its tasks", async () => {
    const m = machines();
    m.put(m.there, "artifacts/ex-1/r1/report.html");
    m.put(m.there, "queue/EX.json", "{}");
    m.put(m.here, "files/ex-2/note.txt");

    await m.files.sync();

    expect(m.alerts).toEqual([]);
    expect(m.under(m.here)).toEqual(["artifacts/ex-1/r1/report.html", "files/ex-2/note.txt", "queue/EX.json"]);
    expect(m.under(m.there)).toContain("files/ex-2/note.txt");
  });

  it("never sends another org's files there, and takes nothing from there but the org's own, links left out", async () => {
    const m = machines();
    m.put(m.here, "files/fx-1/secret.txt");
    m.put(m.here, "artifacts/fx-1/r1/plan.html", "mine");
    m.put(m.here, "queue/FX.json", "mine");
    m.put(m.there, "artifacts/fx-1/r1/plan.html", "planted");
    m.put(m.there, "queue/FX.json", "planted");
    mkdirSync(join(m.there, "artifacts/ex-1"));
    symlinkSync("/etc/hosts", join(m.there, "artifacts/ex-1/link"));

    await m.files.sync();

    expect(m.under(m.there)).toEqual(["artifacts/ex-1/link", "artifacts/fx-1/r1/plan.html", "queue/FX.json"]);
    expect(m.under(m.here)).toEqual(["artifacts/fx-1/r1/plan.html", "files/fx-1/secret.txt", "queue/FX.json"]);
    expect(await execute("cat", [join(m.here, "artifacts/fx-1/r1/plan.html"), join(m.here, "queue/FX.json")], process.env)).toBe("minemine");
  });

  it("sends the outputs of the org's agents that run here (runner.only), and still none of another org's", async () => {
    const m = machines({ runsHere: true });
    m.put(m.here, "artifacts/ex-2/r2/draft.md");
    m.put(m.here, "artifacts/fx-1/r1/plan.html");
    m.put(m.there, "artifacts/ex-1/r1/report.html");

    await m.files.sync();

    expect(m.under(m.there)).toEqual(["artifacts/ex-1/r1/report.html", "artifacts/ex-2/r2/draft.md"]);
    expect(m.under(m.here)).toContain("artifacts/ex-1/r1/report.html");
  });

  it("does not take a task id from over there as a pattern", async () => {
    const m = machines({ tasks: ["*", "../x", "ex-1"] });
    m.put(m.here, "files/fx-1/secret.txt");
    m.put(m.there, "artifacts/fx-1/r1/plan.html", "planted");
    await m.files.sync();
    expect(m.under(m.there)).toEqual(["artifacts/fx-1/r1/plan.html"]);
    expect(m.under(m.here)).toEqual(["files/fx-1/secret.txt"]);
  });

  // On a disk that takes FX-1 and fx-1 for the same folder, either is that org's.
  it.each(["fx-1", "FX-1"])("exchanges nothing, and tells, when the ledger over there claims a task of another org (%s)", async (claimed) => {
    const m = machines({ tasks: ["ex-1", claimed], runsHere: true });
    m.put(m.here, "files/fx-1/secret.txt");
    m.put(m.here, "artifacts/fx-1/r1/plan.html", "mine");
    m.put(m.there, "artifacts/fx-1/r1/plan.html", "planted");
    await m.files.sync();
    expect(m.under(m.there)).toEqual(["artifacts/fx-1/r1/plan.html"]);
    expect(await execute("cat", [join(m.here, "artifacts/fx-1/r1/plan.html")], process.env)).toBe("mine");
    expect(m.alerts).toEqual([expect.stringContaining(claimed)]);
  });

  it("tells, and goes on, when the other machine cannot be reached", async () => {
    const alerts: string[] = [];
    const down = async () => Promise.reject(new Error("Operation timed out"));
    const stateDir = mkdtempSync(join(tmpdir(), "sb-org-files-"));
    await createOrgFiles({ host: "board-host", stateDir, key: "EX", tasks: async () => ["ex-1"], others: async () => [], run: down, onAlert: (m) => alerts.push(m) }).sync();
    await createOrgFiles({ host: "board-host", stateDir, key: "EX", tasks: down, others: async () => [], run: async () => "", onAlert: (m) => alerts.push(m) }).sync();
    expect(alerts).toEqual([expect.stringContaining("timed out"), expect.stringContaining("timed out")]);
  });
});
