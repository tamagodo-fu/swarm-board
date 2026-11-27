// What an agent attached to its output (screenshots, HTML reports), kept in <artifactsDir>/<task id>/.
// Only files directly in that folder are read: other names, links out of it and hidden files are not found.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

const NAME = /^[\w\-][\w.\-]*$/;

export function readArtifact(dir: string, taskId: string, name: string): { body: Buffer; type: string } | null {
  if (!NAME.test(name) || name.includes("..")) return null;
  try {
    const folder = realpathSync(join(dir, taskId));
    const path = realpathSync(join(folder, name));
    if (!path.startsWith(folder + sep) || !statSync(path).isFile()) return null;
    return { body: readFileSync(path), type: TYPES[extname(name).toLowerCase()] ?? "application/octet-stream" };
  } catch {
    return null; // no such folder or file
  }
}
