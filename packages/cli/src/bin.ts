#!/usr/bin/env node
// `sb` / `swarm-board` entry point.
import { createInterface } from "node:readline/promises";
import { text } from "node:stream/consumers";
import { helpText, runCli } from "./cli.ts";
import { openStoreFromEnv } from "./open.ts";

/** One line from the person at the terminal. */
async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

const argv = process.argv.slice(2);
const help = helpText(argv);
if (help !== null) {
  // No ledger for help: reading how to use `sb` must not create or migrate one.
  process.stdout.write(help);
} else {
  const store = await openStoreFromEnv(process.env);
  try {
    process.exitCode = await runCli(argv, {
      store,
      env: process.env,
      stdout: (s) => process.stdout.write(s),
      stderr: (s) => process.stderr.write(s),
      readStdin: () => text(process.stdin),
      ...(process.stdin.isTTY ? { ask } : {}),
    });
  } finally {
    await store.close();
  }
}
