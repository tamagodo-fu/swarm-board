#!/usr/bin/env node
// `sb` / `swarm-board` entry point.
import { createInterface } from "node:readline/promises";
import { text } from "node:stream/consumers";
import { runCli } from "./cli.ts";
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

const store = await openStoreFromEnv(process.env);
try {
  process.exitCode = await runCli(process.argv.slice(2), {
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
