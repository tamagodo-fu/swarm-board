import { createHash } from "node:crypto";

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** sha256 hex of the content. Strings hash as-is; other values as key-sorted JSON. */
export function contentHash(content: unknown): string {
  const text = typeof content === "string" ? content : JSON.stringify(stable(content));
  return createHash("sha256").update(text).digest("hex");
}
