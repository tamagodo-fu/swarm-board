// `sb org …`: one org as a folder (org-files.ts). The person's: they read, write and delete a whole ledger.
import { SwarmBoardError } from "@swarm-board/core";
import type { Args, Command } from "./commands.ts";
import { exportOrg, importOrg, removeOrg, splitBoard } from "./org-files.ts";
import { practiceKeys, practiseMove, type Practice } from "./org-practice.ts";

const need = (a: Args, i: number, what: string): string => {
  const v = a.positionals[i];
  if (!v) throw new SwarmBoardError("validation", `missing ${what}`);
  return v;
};
const lines = (title: string, items: string[]) => (items.length ? `${title}\n${items.map((i) => `  - ${i}\n`).join("")}` : "");

export const orgCommands: Record<string, Command> = {
  "org export": {
    usage: "<KEY|ALL> <new folder> [--only KEY]… [--json]   (one org's ledger, files and settings, without secrets; safe while running. ALL: the conversation over all orgs; --only: just the turns about these)",
    options: { only: { type: "string", multiple: true } },
    human: true,
    noLedger: true,
    run: async (a) => {
      const key = need(a, 0, "org key");
      const out = need(a, 1, "folder");
      const m = await exportOrg(a.io.env, key, out, (a.values.only as string[] | undefined) ?? []);
      const text = `wrote ${key} to ${out}: ${m.facts.rows.tasks} tasks, ${m.facts.rows.events} events\n${lines("移す先で作り直す認証:", m.credentials)}${lines("移す前に見ること:", m.warnings)}`;
      return { value: m, text };
    },
  },
  "org import": {
    usage: "<folder written by sb org export> [--json]   (puts the org on this board, in a ledger file of its own, and checks the counts)",
    human: true,
    noLedger: true,
    run: async (a) => {
      const m = await importOrg(a.io.env, need(a, 0, "folder"));
      const text = `read in ${m.facts.key}: ${m.facts.rows.tasks} tasks, ${m.facts.rows.events} events, the same as written out\n${lines("この機械で作り直す認証:", m.credentials)}${lines("確かめること:", m.warnings)}`;
      return { value: m, text };
    },
  },
  "org remove": {
    usage: "<KEY|ALL> --exported <folder> [--yes] [--json]   (deletes the org from this machine: its ledger, files and settings; only when the folder holds it as it is now. Stop the server, runner and Slack bot first)",
    options: { exported: { type: "string" }, yes: { type: "boolean" } },
    human: true,
    noLedger: true,
    run: async (a) => {
      const key = need(a, 0, "org key");
      const exported = a.values.exported as string | undefined;
      if (!exported) throw new SwarmBoardError("validation", "missing --exported <folder>: write the org out first (sb org export)");
      if (a.values.yes !== true) {
        if (!a.io.ask) throw new SwarmBoardError("validation", "nobody to ask here: add --yes");
        const said = await a.io.ask(`This deletes ${key} from this machine and cannot be undone. Type ${key} to go on: `);
        if (said.trim() !== key) throw new SwarmBoardError("validation", "nothing was deleted");
      }
      const r = await removeOrg(a.io.env, key, exported);
      const unnamed = r.unnamed ? `${r.unnamed} lines of the conversation over all orgs name no org, and stay\n` : "";
      return { value: r, text: `removed ${key}\n${lines("deleted:", r.gone)}${unnamed}${lines("these may still hold it, and so may a copy you made elsewhere with sb backup (look, then delete them yourself):", r.left)}` };
    },
  },
  "org practice": {
    usage: "[KEY|ALL]… [--json]   (writes each org out and reads it in in a temporary folder, compares, and deletes the copy: can it be moved today? Every org on this machine by default. The runner does it weekly)",
    human: true,
    noLedger: true,
    run: async (a) => {
      const keys = a.positionals.length ? a.positionals : practiceKeys(a.io.env);
      if (!keys.length) throw new SwarmBoardError("validation", "missing org key");
      const all: Practice[] = [];
      for (const key of keys) all.push(await practiseMove(a.io.env, key));
      const text = all.map((p) => (p.problems.length ? lines(`${p.key} cannot be moved as it is:`, p.problems) : `${p.key}\tthe same after the move: ${p.tasks} tasks, ${p.events} events, ${p.files!.state + p.files!.chatFiles + p.files!.config} files\n`)).join("");
      return { value: all, text, code: all.some((p) => p.problems.length) ? 1 : 0 };
    },
  },
  "org split": {
    usage: "[--json]   (once: gives each org of a shared SQLite ledger a file of its own. Back up first, and stop the server, runner and Slack bot)",
    human: true,
    noLedger: true,
    run: async (a) => {
      const r = await splitBoard(a.io.env);
      const each = r.orgs.map((o) => `${o.key}\t${o.after.rows.tasks} tasks, last ${o.key}-${o.after.lastTask}, ${o.after.rows.events} events\t${o.differences.length} differences\t${o.ledger}\n`).join("");
      return { value: r, text: `${each}the record: ${r.record}\nthe shared ledger is kept as ${r.old} and takes no more writes: delete it when you no longer need it\n` };
    },
  },
};
