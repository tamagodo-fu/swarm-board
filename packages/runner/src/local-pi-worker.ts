import { text } from "node:stream/consumers";
import type { LocalSampling } from "./local-sampling.ts";

type WorkerRequest = {
  model: string;
  port: number;
  systemPrompt: string;
  input: string;
  provider: string;
  sampling: LocalSampling;
};
type SamplingExtension = {
  on(event: "before_provider_request", handler: (request: { payload: object }) => object): void;
};

async function generate(sdk: string, { model, port, systemPrompt, input, provider, sampling }: WorkerRequest): Promise<void> {
  const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(sdk);
  const cwd = process.cwd();
  const thinkingLevel = sampling.reasoning_effort === "none" ? "off" : sampling.reasoning_effort;
  const modelRuntime = await ModelRuntime.create({
    modelsPath: null, allowModelNetwork: false, refreshOnCreate: false,
    credentials: {
      async read() { return undefined; },
      async list() { return []; },
      async modify() { throw new Error("local Pi credentials are disabled"); },
      async delete() { throw new Error("local Pi credentials are disabled"); },
    },
  });
  modelRuntime.registerProvider(provider, {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    api: "openai-completions", apiKey: "ollama",
    models: [{
      id: model, name: model, reasoning: thinkingLevel !== "off", input: ["text"], contextWindow: 8192, maxTokens: 1600,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsDeveloperRole: false, supportsStore: false, supportsFinishReason: true, maxTokensField: "max_tokens" },
    }],
  });
  const selectedModel = modelRuntime.getModel(provider, model);
  if (!selectedModel) throw new Error("local Pi model unavailable");

  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false }, retry: { enabled: false, provider: { maxRetries: 0 } },
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: cwd, settingsManager, systemPromptOverride: () => systemPrompt, appendSystemPrompt: [],
    noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [(pi: SamplingExtension) => {
      pi.on("before_provider_request", ({ payload }) => ({ ...payload, ...sampling }));
    }],
  });
  await resourceLoader.reload();

  const { session, extensionsResult } = await createAgentSession({
    cwd, agentDir: cwd, model: selectedModel, modelRuntime, thinkingLevel,
    resourceLoader, settingsManager, sessionManager: SessionManager.inMemory(cwd), noTools: "all",
  });
  try {
    if (extensionsResult.errors.length) throw new Error("local Pi sampling extension unavailable");
    await session.bindExtensions({});
    await session.prompt(input, { expandPromptTemplates: false });
    await session.waitForIdle();
    process.stdout.write(JSON.stringify(session.messages));
  } finally {
    session.dispose();
  }
}

try {
  await generate(process.argv[2]!, JSON.parse(await text(process.stdin)));
} catch {
  process.exitCode = 1;
}
