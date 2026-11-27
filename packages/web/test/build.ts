// Build the web once before the browser tests (they run against the real server serving dist/).
import { fileURLToPath } from "node:url";
import { build } from "vite";

export default async function setup() {
  await build({ root: fileURLToPath(new URL("..", import.meta.url)), logLevel: "warn" });
}
