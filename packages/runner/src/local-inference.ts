import { spawn } from "node:child_process";
import { Agent, request } from "node:http";
import { createInterface } from "node:readline";
import { runLocalPi } from "./local-pi.ts";

export function isLocalInferenceModel(value: unknown): value is string {
  return typeof value === "string"
    && value.trim() === value
    && /^[a-z0-9_][a-z0-9_.-]{0,79}(?::[a-z0-9_][a-z0-9_.-]{0,79})?$/i.test(value)
    && !/:(?:cloud|[a-z0-9_.-]*-cloud)$/i.test(value);
}

function localModelInfo(port: number, model: string, signal: AbortSignal): Promise<unknown> {
  // Use an explicit loopback agent so a runner-wide proxy cannot intercept this check.
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("local model unavailable"));
    const req = request({
      hostname: "127.0.0.1", port, path: "/api/show", method: "POST", agent: new Agent({ keepAlive: false }),
      headers: { "Content-Type": "application/json" }, signal,
    }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        fail();
        return;
      }
      let text = "";
      res.setEncoding("utf8");
      res.on("error", fail);
      res.on("data", chunk => {
        text += chunk;
        if (text.length > 4_000_000) {
          res.destroy();
          fail();
        }
      });
      res.on("end", () => {
        try { resolve(JSON.parse(text)); } catch { fail(); }
      });
    });
    req.on("error", fail);
    req.end(JSON.stringify({ model }));
  });
}

function localServerPort(lines: ReturnType<typeof createInterface>, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const bootSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const stop = () => {
      lines.off("line", listen);
      bootSignal.removeEventListener("abort", fail);
    };
    const listen = (line: string) => {
      const match = /Listening on 127\.0\.0\.1:(\d+)\b/.exec(line);
      if (match) {
        stop();
        resolve(Number(match[1]));
      }
    };
    const fail = () => {
      stop();
      reject(new Error("local server unavailable"));
    };
    if (bootSignal.aborted) fail();
    else {
      bootSignal.addEventListener("abort", fail, { once: true });
      lines.on("line", listen);
    }
  });
}

export type LocalOllamaCommand = { executable: string; args: string[] };
type LocalOllamaBackend = { port: number; signal: AbortSignal };

// An ephemeral loopback listener avoids adopting a user's existing server, proxy or cloud settings.
export async function withCheckedLocalOllama<T>(
  model: string,
  use: (backend: LocalOllamaBackend) => Promise<T>,
  command: LocalOllamaCommand = { executable: "ollama", args: ["serve"] },
): Promise<T> {
  if (!isLocalInferenceModel(model)) throw new Error("invalid local model");
  const { HOME, PATH, TMPDIR, OLLAMA_MODELS } = process.env;
  const server = spawn(command.executable, command.args, {
    env: { HOME, PATH, TMPDIR, OLLAMA_MODELS, OLLAMA_HOST: "127.0.0.1:0", OLLAMA_NO_CLOUD: "1",
      OLLAMA_NOPRUNE: "1", OLLAMA_NUM_PARALLEL: "1", OLLAMA_CONTEXT_LENGTH: "8192", OLLAMA_KEEP_ALIVE: "0" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const lines = createInterface({ input: server.stderr });
  const controller = new AbortController();
  const abort = () => controller.abort();
  server.once("exit", abort);
  server.once("error", abort);
  const timer = setTimeout(abort, 120_000);
  try {
    const port = await localServerPort(lines, controller.signal);
    const info = await localModelInfo(port, model, controller.signal) as {
      remote_host?: unknown; remote_model?: unknown; capabilities?: unknown[];
    } | null;
    if (!Array.isArray(info?.capabilities) || !info.capabilities.includes("completion") || info.remote_host || info.remote_model) {
      throw new Error("local model unavailable");
    }
    return await use({ port, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    lines.close();
    server.kill();
  }
}

export type LocalInferenceRequest = {
  model: string;
  systemPrompt: string;
  input: string;
  server?: LocalOllamaCommand;
};

export async function runLocalInference({ model, systemPrompt, input, server }: LocalInferenceRequest): Promise<string> {
  return withCheckedLocalOllama(model, ({ port, signal }) => runLocalPi({
    model, port, input, systemPrompt, signal,
  }), server);
}
