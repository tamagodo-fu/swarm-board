// An agent's question often points at what to look at before answering: its URL has to open from the card.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { Store } from "@swarm-board/core";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const PREVIEW = "http://127.0.0.1:8765/report/";

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

async function seed(store: Store) {
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const t = await store.createTask(org.id, {
    title: "資料を配る",
    state: "Todo",
    definition: { outcome: "配った", acceptance: ["届く"], deliverableForm: "HTML" },
  });
  await store.claimTask(t.id, { agent: "claude-code" });
  await store.openAsk(t.id, { agent: "claude-code", kind: "question", payload: { question: `この版でよいですか? ${PREVIEW}`, options: [{ label: "よい" }] } });
}

describe("a question on the screen", () => {
  it("opens the URL written in it in a new tab", async () => {
    h = await open(seed);
    const link = h.page.locator(`${tid("current")} ${tid("decision")} ${tid("text-link")}`);
    await link.waitFor();
    expect(await link.getAttribute("href")).toBe(PREVIEW);
    expect(await link.getAttribute("target")).toBe("_blank");
  });
});
