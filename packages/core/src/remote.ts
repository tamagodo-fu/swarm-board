// A store used from another machine. The ledger's machine runs `serveStore` (`sb ledger-serve`, reached over ssh);
// the other machine's `sb`, guard, MCP and runner get a Store whose every call is one JSON line there and one back.
// Transactions, migrations and the clock stay on the ledger's machine: only whole store calls cross the link.
import { readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { DEFAULT_MIGRATIONS_DIR } from "./db/migrate.ts";
import { SwarmBoardError } from "./errors.ts";
import type { ErrorCode, Store } from "./types.ts";

/** The newest migration this code knows: both ends must have the same, or one would run its rules on the other's tables. */
export const LEDGER_SCHEMA = readdirSync(DEFAULT_MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort().at(-1)!;

const HELLO = "swarm-board-ledger";

interface Request {
  id: number;
  method: string;
  args: unknown[];
  /** Positions of the arguments left out (JSON would turn them into null and lose a default). */
  unset?: number[];
}

type Reply = { id: number; result?: unknown } | { id: number; error: { code?: string; message: string } };

/** Answers store calls read from `input` on `output`, one at a time, until `input` ends. */
export async function serveStore(store: Store, input: Readable, output: Writable, opts: { schema?: string } = {}): Promise<void> {
  const send = (line: object) => output.write(`${JSON.stringify(line)}\n`);
  send({ ledger: HELLO, schema: opts.schema ?? LEDGER_SCHEMA });
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let req: Request;
    try {
      req = JSON.parse(line) as Request;
    } catch {
      send({ id: null, error: { code: "validation", message: "a request line that is not JSON" } });
      continue;
    }
    // Only the store's own calls: not close, nor what every object has (toString, constructor …).
    const method = req.method in Object.prototype ? undefined : (store as unknown as Record<string, unknown>)[req.method];
    if (req.method === "close" || typeof method !== "function") {
      send({ id: req.id, error: { code: "validation", message: `no store call ${req.method}` } });
      continue;
    }
    const args = req.args.map((a, i) => (req.unset?.includes(i) ? undefined : a));
    try {
      send({ id: req.id, result: await (method as (...a: unknown[]) => Promise<unknown>).apply(store, args) });
    } catch (err) {
      const code = err instanceof SwarmBoardError ? err.code : undefined;
      send({ id: req.id, error: { code, message: err instanceof Error ? err.message : String(err) } });
    }
  }
}

export interface Link {
  readable: Readable;
  writable: Writable;
  /** Closes the link (for a child process: kills it). */
  end(): void;
}

export interface ConnectOptions {
  /** Named in errors, e.g. the ssh host. */
  where: string;
  /** How long one call may wait for its answer before the link is given up. Default 30 s. */
  timeoutMs?: number;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: NodeJS.Timeout;
}

/**
 * A Store whose calls go over a link opened on the first call (a command that never touches the ledger costs
 * nothing). A link that closes or does not answer fails the calls waiting on it; the next call opens a new one.
 * A failed call is never sent again by itself: store calls are not safe to repeat.
 */
export function connectStore(openLink: () => Link, opts: ConnectOptions): Store {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let conn: { link: Link; ready: Promise<void>; pending: Map<number, Pending>; closed: boolean } | null = null;
  let nextId = 1;

  const lost = (why: string) => new Error(`ledger at ${opts.where}: ${why}`);

  function drop(c: NonNullable<typeof conn>, err: Error): void {
    if (c.closed) return;
    c.closed = true;
    if (conn === c) conn = null;
    for (const p of c.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    c.pending.clear();
    c.link.end();
  }

  function connect(): NonNullable<typeof conn> {
    const link = openLink();
    let hello: { resolve: () => void; reject: (e: unknown) => void };
    const ready = new Promise<void>((resolve, reject) => (hello = { resolve, reject }));
    ready.catch(() => undefined); // the calls waiting on it report it
    const c = { link, ready, pending: new Map<number, Pending>(), closed: false };
    let greeted = false;
    const lines = createInterface({ input: link.readable, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (!greeted) {
        // A login shell may print before the ledger speaks: wait for its first line.
        let first: { ledger?: string; schema?: string };
        try {
          first = JSON.parse(line) as typeof first;
        } catch {
          return;
        }
        if (first?.ledger !== HELLO) return;
        greeted = true;
        if (first.schema !== LEDGER_SCHEMA) {
          const err = lost(`its version (${first.schema}) is not this one (${LEDGER_SCHEMA}): update both to the same release`);
          hello.reject(err);
          drop(c, err);
        } else hello.resolve();
        return;
      }
      let reply: Reply;
      try {
        reply = JSON.parse(line) as Reply;
      } catch {
        return drop(c, lost(`sent a line that is not an answer: ${line.slice(0, 80)}`));
      }
      const p = c.pending.get(reply?.id);
      if (!p) return;
      c.pending.delete(reply.id);
      clearTimeout(p.timer);
      if ("error" in reply) p.reject(reply.error.code ? new SwarmBoardError(reply.error.code as ErrorCode, reply.error.message) : new Error(reply.error.message));
      else p.resolve(reply.result);
    });
    const closed = () => {
      const err = lost("the link closed");
      hello.reject(err);
      drop(c, err);
    };
    link.readable.on("close", closed);
    link.readable.on("end", closed);
    link.readable.on("error", closed);
    link.writable.on("error", closed);
    return c;
  }

  function call(method: string, args: unknown[]): Promise<unknown> {
    const c = conn && !conn.closed ? conn : (conn = connect());
    const id = nextId++;
    const unset = args.flatMap((a, i) => (a === undefined ? [i] : []));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => drop(c, lost(`did not answer ${method} in ${timeoutMs / 1000} s`)), timeoutMs);
      c.pending.set(id, { resolve, reject, timer });
      c.ready.then(
        () => {
          if (!c.closed) c.link.writable.write(`${JSON.stringify({ id, method, args, ...(unset.length ? { unset } : {}) } satisfies Request)}\n`);
        },
        () => undefined,
      );
    });
  }

  async function close(): Promise<void> {
    if (conn) drop(conn, lost("closed"));
  }

  return new Proxy({} as Store, {
    get(_target, prop) {
      // Not a promise (`await` looks for then), and nothing else that is not a store call.
      if (typeof prop === "symbol" || prop === "then") return undefined;
      if (prop === "backend") return "sqlite";
      if (prop === "close") return close;
      return (...args: unknown[]) => call(prop, args);
    },
  });
}
