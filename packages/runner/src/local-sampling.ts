import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type LocalSampling = {
  temperature: number;
  top_p?: number;
  reasoning_effort: "none" | "low" | "medium" | "high";
};

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
}

export async function readLocalSampling(model: string): Promise<LocalSampling> {
  // Ollama's OpenAI endpoint accepts top_p. Glimmer supplies top_k in its model manifest.
  const defaults: LocalSampling = /^muse-glimmer(?:-1\.5)?(?::|$)/i.test(model)
    ? { temperature: 1, top_p: 0.95, reasoning_effort: "low" }
    : { temperature: 0, reasoning_effort: "none" };
  let config: unknown;
  try {
    config = JSON.parse(await readFile(join(homedir(), ".config", "pi-local", "models.json"), "utf8"));
  } catch {
    return defaults;
  }
  const models = record(record(config)?.models);
  const overrides = models && Object.hasOwn(models, model) ? record(models[model]) : undefined;
  if (!overrides) return defaults;

  const { temperature, top_p, reasoning_effort } = overrides;
  return {
    ...defaults,
    ...(inRange(temperature, 2) ? { temperature } : {}),
    ...(inRange(top_p, 1) ? { top_p } : {}),
    ...(reasoning_effort === "none" || reasoning_effort === "low" || reasoning_effort === "medium" || reasoning_effort === "high"
      ? { reasoning_effort } : {}),
  };
}
