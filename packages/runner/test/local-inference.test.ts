import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { runLocalInference, withCheckedLocalOllama } from "../src/local-inference.ts";

const fakeOllama = {
  executable: process.execPath,
  args: ["--input-type=module", "-e", `
    import { createServer } from "node:http";
    const server = createServer(async (request, response) => {
      let input = "";
      for await (const chunk of request) input += chunk;
      const { model } = JSON.parse(input);
      if (request.url !== "/api/show" || request.method !== "POST" ||
          process.env.OLLAMA_HOST !== "127.0.0.1:0" || process.env.OLLAMA_NO_CLOUD !== "1" ||
          process.env.OLLAMA_KEEP_ALIVE !== "0" || process.env.HTTPS_PROXY) {
        response.writeHead(500).end();
        return;
      }
      if (model === "missing") {
        response.writeHead(404).end();
        return;
      }
      const info = model === "embedding" ? { capabilities: ["embedding"] } : { capabilities: ["completion"] };
      if (model === "remote") info.remote_model = "destination";
      response.end(JSON.stringify(info));
    });
    server.listen(0, "127.0.0.1", () => console.error("Listening on 127.0.0.1:" + server.address().port));
  `],
};

afterEach(() => vi.unstubAllEnvs());

it("passes a checked local backend to the caller", async () => {
  vi.stubEnv("HTTPS_PROXY", "http://example.com");
  await expect(withCheckedLocalOllama("example:4b", async ({ port, signal }) => {
    expect(port).toBeGreaterThan(0);
    expect(signal.aborted).toBe(false);
    return "answer";
  }, fakeOllama)).resolves.toBe("answer");
});

it.each(["remote", "embedding", "missing"])("rejects the %s model before invoking the caller", async (model) => {
  const use = vi.fn();
  await expect(withCheckedLocalOllama(model, use, fakeOllama)).rejects.toThrow("local model unavailable");
  expect(use).not.toHaveBeenCalled();
});

it.each(["example:cloud", "example:large-cloud", "host/example", "http://example.com"])(
  "rejects the invalid tag %s before starting inference",
  async (model) => {
    await expect(runLocalInference({ model, input: "prompt", systemPrompt: "instructions" })).rejects.toThrow("invalid local model");
  },
);

it("uses shared sampling in the isolated Pi process and returns its completed reply", async () => {
  const home = await mkdtemp(join(tmpdir(), "sb-local-inference-test-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const config = join(home, ".config", "pi-local");
  const sdk = join(home, "sdk");
  const bin = join(home, "bin");
  await mkdir(config, { recursive: true });
  await mkdir(join(sdk, "dist"), { recursive: true });
  await mkdir(bin);
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", bin);
  const model = "muse-glimmer-1.5:30b-nvfp4";
  await writeFile(join(config, "models.json"), JSON.stringify({
    models: { [model]: { temperature: 0.7, top_p: 0.6, reasoning_effort: "medium", apiKey: "ignored" } },
  }));
  await writeFile(join(sdk, "package.json"), JSON.stringify({
    name: "@earendil-works/pi-coding-agent", bin: { pi: "dist/cli.js" }, type: "module",
  }));
  await writeFile(join(sdk, "dist", "cli.js"), "");
  await symlink(join(sdk, "dist", "cli.js"), join(bin, "pi"));
  await writeFile(join(sdk, "dist", "index.js"), `
    export const ModelRuntime = { create: () => ({
      registerProvider(provider, options) { this.model = { provider, model: options.models[0].id }; },
      getModel() { return this.model; },
    }) };
    export const SessionManager = { inMemory() {} };
    export const SettingsManager = { inMemory() {} };
    export class DefaultResourceLoader {
      constructor(options) { this.options = options; }
      async reload() {}
    }
    export async function createAgentSession({ modelRuntime, resourceLoader, thinkingLevel, noTools }) {
      const loader = resourceLoader.options;
      if (noTools !== "all" || !loader.noExtensions || process.env.HOME !== process.cwd() ||
          process.env.HOME === ${JSON.stringify(home)} || process.env.PI_OFFLINE !== "1") {
        throw new Error("Pi process was not isolated");
      }
      let sampling;
      loader.extensionFactories[0]({ on: (_, handler) => { sampling = handler({ payload: {} }); } });
      return {
        extensionsResult: { errors: [] },
        session: {
          async bindExtensions() {},
          async prompt(input) {
            const text = JSON.stringify({ input, system: loader.systemPromptOverride(), sampling, thinkingLevel });
            this.messages = [{ role: "assistant", ...modelRuntime.model, stopReason: "stop", content: [{ type: "text", text }] }];
          },
          async waitForIdle() {},
          dispose() {},
        },
      };
    }
  `);

  const result = await runLocalInference({
    model, systemPrompt: "instructions", input: "prompt", server: fakeOllama,
  });
  expect(JSON.parse(result)).toEqual({
    input: "prompt", system: "instructions", thinkingLevel: "medium",
    sampling: { temperature: 0.7, top_p: 0.6, reasoning_effort: "medium" },
  });
});
