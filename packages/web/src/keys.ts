// Keys work the same everywhere: on the Inbox's current item, or on the task open in the board's peek.
import { useEffect } from "react";
import { act, currentItem, later, S, set, shownReport, taskById, undo } from "./store.ts";
import { kindOf, openAsk, questionOf } from "./view.ts";

function keyTask() {
  if (S.view === "board") return S.cur ? taskById(S.cur) : undefined;
  // the keys decide tasks: not the one hidden behind a weekly report
  if (S.view === "queue") return shownReport() ? undefined : currentItem()?.task;
  return undefined;
}

function onKey(e: KeyboardEvent): void {
  const el = e.target as HTMLElement;
  if (["TEXTAREA", "INPUT", "SELECT"].includes(el.tagName) || el.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "?") return set({ helpOpen: !S.helpOpen });
  if (e.key === "z") return e.preventDefault(), void undo();
  const t = keyTask();
  if (!t || !kindOf(t)) return;
  const ask = openAsk(t);
  const question = kindOf(t) === "ask" && ask?.kind === "question";
  if (e.key === "l" && S.view === "queue") void later(t);
  else if (e.key === "x") void act(t, "archive");
  else if (e.key === "d") void act(t, "done");
  else if (e.key === "r") void act(t, "reject");
  else if (e.key === "Enter" && !question && el.tagName !== "BUTTON") e.preventDefault(), void act(t, "go");
  else if (/^[a-g]$/.test(e.key) && question && questionOf(ask!).opts[e.key.charCodeAt(0) - 97]) void act(t, "go", "", e.key.charCodeAt(0) - 97);
}

export function useKeys(): void {
  useEffect(() => {
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
