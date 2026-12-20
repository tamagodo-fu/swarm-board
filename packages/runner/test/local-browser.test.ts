import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { localBrowserUrl, readLocalBrowserPage } from "../src/local-browser.ts";

const network = vi.hoisted(() => ({ resolve4: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolve4 = network.resolve4;
  },
}));
vi.mock("node:https", () => ({ request: network.request }));

const url = "https://example.com/brief";

function respond(statusCode: number, headers: Record<string, string>, body = "") {
  network.request.mockImplementation((_options, callback) => Object.assign(new EventEmitter(), {
    end: () => callback(Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers })),
  }));
}

beforeEach(() => {
  network.resolve4.mockReset().mockResolvedValue(["93.184.215.14"]);
  network.request.mockReset();
});

describe("local browser task", () => {
  it("reads a URL from the explicit first line", () => {
    expect(localBrowserUrl(`Browser-Read: ${url}\r\nWhat changed?`)).toBe(url);
    expect(localBrowserUrl(`Summarize this\nBrowser-Read: ${url}`)).toBeUndefined();
  });

  it.each([
    "http://example.com/brief",
    "https://username:password@example.com/brief",
    "https://example.com/brief?token=secret",
    "https://example.com/brief#section",
    "https://example.com:8443/brief",
    "https://127.0.0.1/brief",
    "https://[::1]/brief",
    "https://example.com/brief continue",
  ])("rejects unsafe URL syntax %s", async target => {
    expect(localBrowserUrl(`Browser-Read: ${target}`)).toBeUndefined();
    await expect(readLocalBrowserPage(target, [target])).rejects.toThrow();
    expect(network.resolve4).not.toHaveBeenCalled();
  });

  it.each(["https://example.com/other", "https://example.com.evil.example/brief"])(
    "requires an exact allowlist URL for %s",
    async target => {
      await expect(readLocalBrowserPage(target, [url])).rejects.toThrow();
      expect(network.resolve4).not.toHaveBeenCalled();
    },
  );

  it.each(["0.0.0.0", "10.1.2.3", "100.100.100.100", "127.0.0.1", "169.254.169.254", "192.168.1.2"])(
    "refuses a DNS answer containing non-public address %s",
    async address => {
      network.resolve4.mockResolvedValue(["93.184.215.14", address]);
      await expect(readLocalBrowserPage(url, [url])).rejects.toThrow();
      expect(network.request).not.toHaveBeenCalled();
    },
  );

  it.each(["https://example.com/other", "https://other.example.com/brief", "http://127.0.0.1/"])(
    "never follows redirection to %s",
    async location => {
      respond(302, { location });
      await expect(readLocalBrowserPage(url, [url, location])).rejects.toThrow();
      expect(network.request).toHaveBeenCalledTimes(1);
      expect(network.request.mock.calls[0]?.[0]).toMatchObject({
        hostname: "93.184.215.14",
        servername: "example.com",
        path: "/brief",
        method: "GET",
        headers: { Host: "example.com" },
      });
    },
  );

  it("rejects oversized bodies and non-text content", async () => {
    respond(200, { "content-type": "text/html" }, "x".repeat(1_100_000));
    await expect(readLocalBrowserPage(url, [url])).rejects.toThrow();
    respond(200, { "content-type": "application/octet-stream" }, "sample");
    await expect(readLocalBrowserPage(url, [url])).rejects.toThrow();
  });

  it.runIf(process.env.SWARM_BOARD_CHROME_TEST === "1")(
    "renders only visible text in real Chrome without sending page-initiated requests",
    async () => {
      const unexpectedRequests: string[] = [];
      const server = createServer((req, res) => {
        unexpectedRequests.push(req.url ?? "");
        res.end("Unexpected browser response");
      });
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      try {
        const port = (server.address() as { port: number }).port;
        const outbound = `http://127.0.0.1:${port}/outbound`;
        respond(200, { "content-type": "text/html; charset=utf-8" }, `
          <!doctype html><html><head>
          <meta http-equiv="refresh" content="0; url=${outbound}">
          <link rel="stylesheet" href="${outbound}">
          <link rel="prefetch" href="${outbound}">
          </head><body>
          <span aria-label="Hidden" style="display: none">private words</span>
          <script>document.body.textContent = "script ran"; fetch("${outbound}");</script>
          <iframe src="${outbound}"></iframe>
          <img src="${outbound}" alt="">
          <p>Rendered 日本語</p>
          <p>${"x".repeat(3_000)}</p>
          </body></html>
        `);
        const result = await readLocalBrowserPage(url, [url]);
        expect(result.url).toBe(url);
        expect(result.text).toMatch(/^Rendered 日本語\s+x/);
        expect(result.text).toHaveLength(2500);
        expect(unexpectedRequests).toEqual([]);
      } finally {
        await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      }
    },
  );
});
