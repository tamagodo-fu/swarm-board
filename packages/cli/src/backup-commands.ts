// `sb backup` / `sb restore`. The person's: a copy holds every org's ledger, and restoring overwrites it.
import { SwarmBoardError } from "@swarm-board/core";
import { createBackup, restoreBackup } from "./backup.ts";
import type { Command } from "./commands.ts";

export const backupCommands: Record<string, Command> = {
  backup: {
    usage: "[folder] [--json]   (a consistent copy of the SQLite ledger, artifacts and files; default folder <state>/backups; safe while running)",
    human: true,
    noLedger: true,
    run: async (a) => {
      const path = await createBackup(a.io.env, a.positionals[0]);
      return { value: { path }, text: `backed up to ${path}\n` };
    },
  },
  restore: {
    usage: "<backup folder> [--json]   (stop the server, runner and Slack bot first; what it replaces is renamed, not deleted)",
    human: true,
    noLedger: true,
    run: async (a) => {
      const from = a.positionals[0];
      if (!from) throw new SwarmBoardError("validation", "missing backup folder");
      const r = restoreBackup(a.io.env, from);
      const kept = r.kept.map((p) => `kept the earlier one as ${p}\n`).join("");
      return { value: r, text: `restored ${r.ledger} and the files in ${r.stateDir}\n${kept}` };
    },
  },
};
