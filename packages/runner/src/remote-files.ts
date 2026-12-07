// For the runner of a machine whose ledger is on another (`runner.only`, SWARM_BOARD_DB=ssh://<host>). Its agents'
// output artifacts land in this machine's state folder, but the server that shows them runs over there; the files
// the person attached to a task are over there, but this machine's agents are told their paths here. Each tick
// sends the one and fetches the other. Nothing is deleted on either side.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { sshArgs } from "@swarm-board/cli/open";

export interface RemoteFilesOptions {
  /** The ledger's host, as in SWARM_BOARD_DB=ssh://<host>. */
  host: string;
  stateDir: string;
  /** The state folder over there, from its home folder (or absolute). Default `.local/state/swarm-board`. */
  remoteStateDir?: string;
  run: (bin: string, args: string[]) => Promise<unknown>;
  onAlert: (message: string) => void;
}

export function createRemoteFiles(o: RemoteFilesOptions) {
  const remote = `${o.host}:${(o.remoteStateDir ?? ".local/state/swarm-board").replace(/\/$/, "")}`;
  // The ledger link's options (never prompt, the one shared connection), without its host and command.
  const ssh = ["ssh", ...sshArgs({ kind: "ssh", host: o.host, command: "sb ledger-serve" }).slice(0, -2)].join(" ");
  const rsync = (from: string, to: string) => o.run("rsync", ["-a", "-e", ssh, from, to]);

  async function sync(): Promise<void> {
    for (const dir of ["artifacts", "files"]) mkdirSync(join(o.stateDir, dir), { recursive: true });
    try {
      await rsync(`${o.stateDir}/artifacts/`, `${remote}/artifacts/`);
      await rsync(`${remote}/files/`, `${o.stateDir}/files/`);
    } catch (err) {
      o.onAlert(`could not sync artifacts and task files with ${o.host}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { sync };
}
