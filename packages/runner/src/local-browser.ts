import { Resolver } from "node:dns/promises";
import { addAbortListener } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:https";
import type { IncomingMessage } from "node:http";
import { BlockList, createServer, isIP, isIPv4 } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rootCertificates } from "node:tls";

const maxPageBytes = 1_000_000;
const maxTextLength = 2500;
const nonPublicIPv4 = new BlockList();
// Block IPv4 special-use networks, including loopback, link-local, shared and private addresses.
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  nonPublicIPv4.addSubnet(address, prefix);
}

function exactHttpsUrl(value: string): URL | undefined {
  if (value.length > 2048 || /[?#\s]/u.test(value)) return undefined;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.href !== value || url.port || url.username || url.password) return undefined;
  const host = url.hostname;
  if (isIP(host) || !host.includes(".") || host.endsWith(".") || /\.(?:localhost|local|internal|home\.arpa)$/i.test(host)) return undefined;
  return url;
}

/** Only the first line can name a page to open. Text below it is the person's question. */
export function localBrowserUrl(description: string): string | undefined {
  const match = /^Browser-Read: (\S+)(?:\r?\n|$)/u.exec(description);
  return match?.[1] && exactHttpsUrl(match[1]) ? match[1] : undefined;
}

async function publicAddress(host: string, signal: AbortSignal): Promise<string> {
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  const abort = addAbortListener(signal, () => resolver.cancel());
  try {
    signal.throwIfAborted();
    const addresses = await resolver.resolve4(host);
    const first = addresses[0];
    if (!first || addresses.some(address => !isIPv4(address) || nonPublicIPv4.check(address))) {
      throw new Error("Browser URL has no exclusively public IPv4 DNS answers");
    }
    return first;
  } finally {
    abort[Symbol.dispose]();
  }
}

async function fetchPage(url: URL, signal: AbortSignal): Promise<{ body: Buffer; contentType: string }> {
  const address = await publicAddress(url.hostname, signal);
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    // Use the checked address for the socket and the original hostname for TLS verification and HTTP.
    const req = request({
      hostname: address,
      servername: url.hostname,
      path: url.pathname,
      method: "GET",
      headers: { Host: url.hostname, Accept: "text/html, text/plain", "Accept-Encoding": "identity" },
      ca: [...rootCertificates],
      rejectUnauthorized: true,
      agent: false,
      signal,
    }, resolve);
    req.on("error", reject);
    req.end();
  });
  const contentType = response.headers["content-type"];
  const encoding = response.headers["content-encoding"];
  if (response.statusCode !== 200 || !contentType ||
      !/^text\/(?:html|plain)(?:\s*;\s*charset\s*=\s*"?[a-z0-9_-]+"?)?$/i.test(contentType) ||
      (encoding !== undefined && encoding !== "identity")) {
    response.destroy();
    throw new Error("Browser URL did not return a direct HTML or plain text response");
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxPageBytes) throw new Error("Browser page is too large");
    chunks.push(chunk);
  }
  return { body: Buffer.concat(chunks, size), contentType };
}

async function renderPage(url: string, pageData: { body: Buffer; contentType: string }, signal: AbortSignal): Promise<string> {
  const { chromium } = await import("playwright-core");
  const home = await mkdtemp(join(tmpdir(), "swarm-board-browser-"));
  // Reject every socket, including browser traffic that does not use page request interception.
  const proxy = createServer(socket => socket.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      proxy.once("error", reject);
      proxy.listen(0, "127.0.0.1", resolve);
    });
    const proxyAddress = proxy.address();
    if (!proxyAddress || typeof proxyAddress === "string") throw new Error("Browser network isolation unavailable");
    signal.throwIfAborted();
    const browser = await chromium.launch({
      channel: "chrome", headless: true, chromiumSandbox: true, timeout: 8000,
      env: { HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, TMPDIR: home, PATH: process.env.PATH },
      proxy: { server: `http://127.0.0.1:${proxyAddress.port}`, bypass: "<-loopback>" },
      args: ["--host-resolver-rules=MAP * ~NOTFOUND"],
    });
    const abort = addAbortListener(signal, () => { void browser.close().catch(() => {}); });
    try {
      return await renderDocument(browser, url, pageData);
    } finally {
      abort[Symbol.dispose]();
      await browser.close();
    }
  } finally {
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}

async function renderDocument(browser: import("playwright-core").Browser, url: string, pageData: { body: Buffer; contentType: string }): Promise<string> {
  const context = await browser.newContext({
    offline: true, javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false,
  });
  const page = await context.newPage();
  let served = false;
  await context.route("**/*", async route => {
    const req = route.request();
    if (served || req.url() !== url || req.method() !== "GET" || !req.isNavigationRequest() || req.frame() !== page.mainFrame()) {
      await route.abort();
      return;
    }
    served = true;
    await route.fulfill({
      ...pageData,
      headers: { "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" },
    });
  });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6000 });
  if (!served || page.url() !== url) throw new Error("Browser did not stay at the requested URL");
  const body = page.locator("body");
  const text = await body.isVisible() ? (await body.innerText({ timeout: 3000 })).trim().slice(0, maxTextLength) : "";
  if (!text) throw new Error("Browser page has no visible text");
  return text;
}

export async function readLocalBrowserPage(value: string, allowedUrls: readonly string[], options?: { signal?: AbortSignal }): Promise<{ url: string; text: string }> {
  const url = exactHttpsUrl(value);
  if (!url || !allowedUrls.includes(value)) throw new Error("Browser URL is not allowlisted");
  const timeout = AbortSignal.timeout(20000);
  const signal = options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const pageData = await fetchPage(url, signal);
  const text = await renderPage(value, pageData, signal);
  return { url: value, text };
}
