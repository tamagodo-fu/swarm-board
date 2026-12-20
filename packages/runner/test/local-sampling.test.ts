import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { readLocalSampling } from "../src/local-sampling.ts";

const model = "muse-glimmer-1.5:30b-nvfp4";

afterEach(() => vi.unstubAllEnvs());

async function configFile(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "sb-local-sampling-test-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  vi.stubEnv("HOME", home);
  const config = join(home, ".config", "pi-local");
  await mkdir(config, { recursive: true });
  return join(config, "models.json");
}

it("reads only the exact model's allowed settings at invocation time", async () => {
  const config = await configFile();
  await writeFile(config, JSON.stringify({
    models: {
      [model]: { temperature: 1.5, top_p: 0.4, reasoning_effort: "high", baseUrl: "ignored", tools: ["ignored"] },
      [model.toUpperCase()]: { temperature: 0.2 },
    },
  }));
  await expect(readLocalSampling(model)).resolves.toEqual({ temperature: 1.5, top_p: 0.4, reasoning_effort: "high" });
  await expect(readLocalSampling(model.toUpperCase())).resolves.toEqual({ temperature: 0.2, top_p: 0.95, reasoning_effort: "low" });
  await expect(readLocalSampling("muse-glimmer-1.5:other")).resolves.toEqual({ temperature: 1, top_p: 0.95, reasoning_effort: "low" });

  await writeFile(config, JSON.stringify({ models: { [model]: { reasoning_effort: "none" } } }));
  await expect(readLocalSampling(model)).resolves.toEqual({ temperature: 1, top_p: 0.95, reasoning_effort: "none" });
});

it("preserves defaults when the file is absent, malformed, or contains invalid settings", async () => {
  const config = await configFile();
  await expect(readLocalSampling("other")).resolves.toEqual({ temperature: 0, reasoning_effort: "none" });
  await writeFile(config, "{ malformed");
  await expect(readLocalSampling(model)).resolves.toEqual({ temperature: 1, top_p: 0.95, reasoning_effort: "low" });
  for (const values of [
    { temperature: -0.1, top_p: 1.1, reasoning_effort: "unlimited" },
    { temperature: 2.1, top_p: -0.1, reasoning_effort: false },
    { temperature: "1", top_p: null, reasoning_effort: ["high"] },
  ]) {
    await writeFile(config, JSON.stringify({ models: { [model]: values } }));
    await expect(readLocalSampling(model)).resolves.toEqual({ temperature: 1, top_p: 0.95, reasoning_effort: "low" });
  }
  await writeFile(config, JSON.stringify({ models: { [model]: { temperature: 2.1, top_p: 0 } } }));
  await expect(readLocalSampling(model)).resolves.toEqual({ temperature: 1, top_p: 0, reasoning_effort: "low" });
});
