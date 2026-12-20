import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readLocalSampling } from "./local-sampling.ts";

const PACKAGE = "@earendil-works/pi-coding-agent";
const PROVIDER = "swarm-local-ollama";
const WORKER = fileURLToPath(new URL("./local-pi-worker.ts", import.meta.url));

type PiMessage = {
  role?: string;
  model?: string;
  provider?: string;
  stopReason?: string;
  content?: Array<{ type?: string; text?: string }>;
};

export function readPiText(output: string, model: string): string {
  const incomplete = () => new Error("incomplete local reply");
  let messages: PiMessage[];
  try {
    messages = JSON.parse(output);
  } catch {
    throw incomplete();
  }
  if (!Array.isArray(messages)) throw incomplete();
  const reply = messages.at(-1);
  if (messages.slice(0, -1).some(message => message?.role !== "user") ||
    reply?.role !== "assistant" || reply.stopReason !== "stop" ||
    reply.model !== model || reply.provider !== PROVIDER || !Array.isArray(reply.content)) throw incomplete();

  const text: string[] = [];
  for (const part of reply.content) {
    if (part?.type === "thinking") continue;
    if (part?.type !== "text" || typeof part.text !== "string") throw incomplete();
    text.push(part.text);
  }
  return text.join("");
}

async function resolvePiSdk(): Promise<string> {
  // Global npm bins link to the package CLI. Read the package metadata without running the CLI.
  for (const path of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    try {
      const pi = await realpath(join(path, "pi"));
      const root = dirname(dirname(pi));
      const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
      if (manifest.name === PACKAGE && manifest.bin?.pi &&
        await realpath(join(root, manifest.bin.pi)) === pi) {
        return pathToFileURL(join(root, "dist", "index.js")).href;
      }
    } catch {
      // A PATH entry may be empty, a shim, or a different Pi installation.
    }
  }
  try {
    return import.meta.resolve(PACKAGE);
  } catch {
    throw new Error("local Pi SDK unavailable");
  }
}

type LocalPiRequest = { model: string; port: number; systemPrompt: string; input: string; signal: AbortSignal };

export async function runLocalPi({ model, port, systemPrompt, input, signal }: LocalPiRequest): Promise<string> {
  const sdk = await resolvePiSdk();
  const sampling = await readLocalSampling(model);
  const dir = await mkdtemp(join(await realpath(tmpdir()), "swarm-local-pi-"));
  try {
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, [WORKER, sdk], {
        cwd: dir, env: { HOME: dir, TMPDIR: dir, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1", PI_TELEMETRY: "0" },
        signal, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024,
      }, (error, stdout) => {
        if (error) reject(new Error("local Pi failed"));
        else resolve(stdout);
      });
      child.stdin?.on("error", () => child.kill("SIGKILL"));
      child.stdin?.end(JSON.stringify({ model, port, systemPrompt, input, provider: PROVIDER, sampling }));
    });
    return readPiText(output, model);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
