import type { Attention, Task } from "./types.ts";

/** What is asked of you, independent of the board column (mock `att()`). */
export function attention(t: Task): Attention | null {
  if (t.landing) return "land";
  if (t.state.name === "In Review") return "rev";
  const asking = t.asks.some((a) => a.status === "open");
  if ((t.state.name === "In Progress" && asking) || (t.state.name === "Triage" && !t.drafting)) return "wait";
  if ((t.state.name === "In Progress" && !t.heldByHand) || (t.state.name === "Triage" && t.drafting)) return "work";
  return null;
}
