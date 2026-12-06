import { closeSync, createReadStream, fstatSync, openSync, readSync } from "node:fs";

const CHUNK_BYTES = 64 * 1024;
const NEWLINE = 0x0a;

/** Read only as far back as the caller needs, yielding complete UTF-8 lines across chunk boundaries. */
export function* newestTranscriptLines(path: string): Generator<string> {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let end = fstatSync(fd).size;
    let suffix: Buffer[] = [];
    while (end > 0) {
      const start = Math.max(0, end - buffer.length);
      const length = end - start;
      let read = 0;
      while (read < length) {
        const count = readSync(fd, buffer, read, length - read, start + read);
        if (!count) return; // the file was truncated while it was open
        read += count;
      }

      let lineEnd = length;
      while (lineEnd > 0) {
        const newline = buffer.lastIndexOf(NEWLINE, lineEnd - 1);
        if (newline < 0) break;
        const part = buffer.subarray(newline + 1, lineEnd);
        yield suffix.length ? Buffer.concat([part, ...suffix.reverse()]).toString("utf8") : part.toString("utf8");
        suffix = [];
        lineEnd = newline;
      }
      if (lineEnd > 0) suffix.push(Buffer.from(buffer.subarray(0, lineEnd)));
      end = start;
    }
    if (suffix.length) yield Buffer.concat(suffix.reverse()).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Stream the observed file size, letting the next tick pick up any concurrent append. */
export async function* oldestTranscriptLines(path: string, size: number): AsyncGenerator<string> {
  if (!size) return;
  const stream = createReadStream(path, { encoding: "utf8", end: size - 1 });
  let prefix: string[] = [];
  for await (const chunk of stream) {
    const lines = String(chunk).split("\n");
    const tail = lines.pop()!;
    if (lines.length) {
      prefix.push(lines[0]!);
      yield prefix.join("");
      yield* lines.slice(1);
      prefix = [];
    }
    if (tail) prefix.push(tail);
  }
  if (prefix.length) yield prefix.join("");
}
