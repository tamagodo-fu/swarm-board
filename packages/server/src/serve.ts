import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp, type AppOptions } from "./app.ts";

export interface ServerOptions extends AppOptions {
  /** 0 picks a free port. */
  port: number;
  /** Built web (packages/web/dist). Omit to serve the API only. */
  staticDir?: string;
}

/**
 * The screen shows text an agent wrote (Markdown images, links, report frames): nothing on it may load from, or
 * frame, anywhere but this server.
 */
const SCREEN_CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'";

export interface RunningServer {
  host: "127.0.0.1";
  port: number;
  url: string;
  close(): Promise<void>;
}

/** Local only: binds 127.0.0.1 (no auth; the OS user is the only user). */
export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const app = createApp(opts);
  app.all("/api/*", (c) => c.json({ error: "not_found", message: `${c.req.path} not found` }, 404));
  if (opts.staticDir) {
    app.use("/*", async (c, next) => {
      await next();
      if (!c.req.path.startsWith("/api/")) c.header("content-security-policy", SCREEN_CSP);
    });
    app.use("/*", serveStatic({ root: opts.staticDir }));
    app.get("*", serveStatic({ path: join(opts.staticDir, "index.html") }));
  }
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, port: opts.port, hostname: "127.0.0.1" }, () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    host: "127.0.0.1",
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        app.close();
        if ("closeAllConnections" in server) server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
