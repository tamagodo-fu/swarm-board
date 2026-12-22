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

/** The state folder over there, and rsync to and from it. */
function linkTo(o: RemoteFilesOptions) {
  // The ledger link's options (never prompt, the one shared connection), without its host and command.
  const ssh = ["ssh", ...sshArgs({ kind: "ssh", host: o.host, command: "sb ledger-serve" }).slice(0, -2)].join(" ");
  return {
    remote: `${o.host}:${(o.remoteStateDir ?? ".local/state/swarm-board").replace(/\/$/, "")}`,
    rsync: (flags: string, ...rest: string[]) => o.run("rsync", [flags, "-e", ssh, ...rest]),
  };
}

export function createRemoteFiles(o: RemoteFilesOptions) {
  const { remote, rsync } = linkTo(o);

  async function sync(): Promise<void> {
    for (const dir of ["artifacts", "files"]) mkdirSync(join(o.stateDir, dir), { recursive: true });
    try {
      await rsync("-a", `${o.stateDir}/artifacts/`, `${remote}/artifacts/`);
      await rsync("-a", `${remote}/files/`, `${o.stateDir}/files/`);
    } catch (err) {
      o.onAlert(`could not sync artifacts and task files with ${o.host}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { sync };
}

export interface OrgFilesOptions extends RemoteFilesOptions {
  key: string;
  /** The ids of the org's tasks. */
  tasks: () => Promise<string[]>;
  /** Those of every other org on the board. */
  others: () => Promise<string[]>;
  /** Some of its agents run here (`runner.only`): their outputs are sent there. */
  runsHere?: boolean;
}

/**
 * For the machine the person looks at the board on, while an org's ledger and runner are on another (ledgers.json):
 * fetches the outputs of the org's tasks and its start line, and sends the files the person attached to them here.
 * Only that org's, by task id, both ways: the other machine may be shared, and must neither get nor change the rest.
 */
export function createOrgFiles(o: OrgFilesOptions) {
  const { remote, rsync } = linkTo(o);
  // -rt, not -a: links are left out.
  const only = (names: string[], from: string, to: string) => rsync("-rt", ...names.map((n) => `--include=${n}`), "--exclude=*", from, to);

  async function sync(): Promise<void> {
    for (const dir of ["artifacts", "files", "queue"]) mkdirSync(join(o.stateDir, dir), { recursive: true });
    try {
      // An id comes from the ledger over there: it must not say more than one folder.
      const [ids, others] = [await o.tasks(), new Set((await o.others()).map((id) => id.toLowerCase()))];
      const taken = ids.filter((id) => others.has(id.toLowerCase())); // the disk may not tell FX-1 from fx-1
      if (taken.length) throw new Error(`its ledger claims tasks of another org: ${taken.slice(0, 5).join(", ")}`);
      const folders = ids.filter((id) => /^[\w-]+$/.test(id)).flatMap((id) => [`/${id}/`, `/${id}/**`]);
      if (o.runsHere) await only(folders, `${o.stateDir}/artifacts/`, `${remote}/artifacts/`);
      await only(folders, `${remote}/artifacts/`, `${o.stateDir}/artifacts/`);
      await only([`/${o.key}.json`], `${remote}/queue/`, `${o.stateDir}/queue/`);
      await only(folders, `${o.stateDir}/files/`, `${remote}/files/`);
    } catch (err) {
      o.onAlert(`could not sync the files of ${o.key} with ${o.host}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { sync };
}
