// `sb` — argv in, text or JSON out. The store is injected so tests can use an in-memory one.
import { parseArgs } from "node:util";
import { SwarmBoardError, type Store } from "@swarm-board/core";
import { COMMANDS, type Args } from "./commands.ts";

export interface CliIo {
  store: Store;
  env: Record<string, string | undefined>;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  readStdin: () => Promise<string>;
  /** `sb helper`'s way to herdr. Default: the herdr command. */
  herdr?: import("./helper.ts").HerdrCall;
  /** How often `sb ask` re-reads the ask. Default 1000 ms. */
  pollMs?: number;
  /** `sb init`'s questions. Absent when nobody can answer. */
  ask?: (question: string) => Promise<string>;
  /** `sb init`'s Node check. Default: this process's. */
  nodeVersion?: string;
}

const OPTIONS = {
  json: { type: "boolean" },
  org: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const json = argv.includes("--json");
  const help = helpText(argv);
  if (help !== null) {
    io.stdout(help);
    return 0;
  }
  try {
    const { name, command, rest } = findCommand(argv);
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { ...OPTIONS, ...command.options },
    });
    const args: Args = {
      values: values as Args["values"],
      positionals,
      ctx: { store: io.store, org: (values.org as string | undefined) ?? io.env.SWARM_BOARD_ORG, run: io.env.SWARM_BOARD_RUN, task: io.env.SWARM_BOARD_TASK, pane: io.env.HERDR_PANE_ID },
      io,
    };
    // An agent must not approve its own work: human operations are refused where an agent runs.
    if (command.human && io.env.SWARM_BOARD_AGENT) {
      throw new SwarmBoardError("validation", `sb ${name} is a human operation; it is refused while SWARM_BOARD_AGENT is set`);
    }
    const result = await command.run(args);
    io.stdout(json ? JSON.stringify(result.value ?? null, null, 2) + "\n" : stripControl(result.text));
    return result.code ?? 0;
  } catch (e) {
    if (e instanceof SwarmBoardError) {
      io.stderr(json ? JSON.stringify({ error: { code: e.code, message: e.message } }) + "\n" : stripControl(`error: ${e.code}: ${e.message}\n`));
      return 1;
    }
    if (e instanceof TypeError && "code" in e && String(e.code).startsWith("ERR_PARSE_ARGS")) {
      io.stderr(stripControl(`error: validation: ${e.message}\n`));
      return 1;
    }
    throw e;
  }
}

/** False for the commands that run without opening the ledger (they must not create, migrate or hold it). */
export function usesLedger(argv: string[]): boolean {
  try {
    return !findCommand(argv).command.noLedger;
  } catch {
    return true; // runCli reports what is wrong with the line.
  }
}

/** The help argv asks for, or null. Needs no ledger, so `sb` prints it without opening one. */
export function helpText(argv: string[]): string | null {
  if (argv[0] === "--help" || argv[0] === "-h") return `${usage()}\n`;
  try {
    const { name, command, rest } = findCommand(argv);
    const { values } = parseArgs({ args: rest, allowPositionals: true, options: { ...OPTIONS, ...command.options } });
    return values.help ? `sb ${name} ${command.usage}\n` : null;
  } catch {
    return null; // runCli reports what is wrong with the line.
  }
}

/** Agent-written text may carry terminal escapes; keep only tab and newline. */
const stripControl = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

/** The command is the first one or two words (`sb claim`, `sb tasks list`); options come after. */
function findCommand(argv: string[]) {
  for (const n of [2, 1]) {
    const name = argv.slice(0, n).join(" ");
    const command = COMMANDS[name];
    if (command) return { name, command, rest: argv.slice(n) };
  }
  const words = argv.filter((a) => !a.startsWith("-")).slice(0, 2);
  throw new SwarmBoardError("validation", `${words.length ? `unknown command: ${words.join(" ")}\n` : ""}${usage()}`);
}

export function usage(): string {
  return ["usage:", ...Object.entries(COMMANDS).map(([n, c]) => `  sb ${n} ${c.usage}`)].join("\n");
}
