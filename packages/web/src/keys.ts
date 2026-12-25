// Keys work the same everywhere: on the Inbox's keyed card (picked from the list, else the head of the flow),
// or on the task open in the board's peek.
import { useEffect } from "react";
import { pressMain } from "./actions.tsx";
import { openView, VIEWS } from "./rail.tsx";
import { act, keyedItem, later, listedTasks, S, set, showCard, taskById, undo } from "./store.ts";
import { focusSearch } from "./search.tsx";
import { kindOf, openAsk, questionOf } from "./view.ts";

function keyTask() {
  if (S.view === "board") return S.cur ? taskById(S.cur) : undefined;
  if (S.view === "queue") return keyedItem()?.task;
  return undefined;
}

const isField = (el: HTMLElement) => ["TEXTAREA", "INPUT", "SELECT"].includes(el.tagName) || el.isContentEditable;

/**
 * ⌥1…⌥4: the places of the side bar. ⌃1…⌃9: the n-th task of the Inbox's list. Read by the physical key, as ⌥
 * turns a digit into a symbol on a Mac. In a field ⌥ is left to typing that symbol; ⌃ types nothing, so it works.
 */
function onDigit(e: KeyboardEvent, el: HTMLElement): boolean {
  const n = Number(/^Digit([1-9])$/.exec(e.code)?.[1]);
  if (!n || e.altKey === e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return false;
  // under a dialog, and while a report's draft is being corrected (that text lives only on screen), nothing moves
  if (document.querySelector('dialog[open], [data-testid="report"] textarea')) return false;
  if (e.altKey) {
    const view = VIEWS[n - 1];
    if (!view || isField(el)) return false;
    openView(view);
  } else {
    const t = S.view === "queue" ? listedTasks()[n - 1] : undefined;
    if (!t) return false;
    // the focus leaves where it was, so that Enter is the main button of the picked task
    el.blur();
    document.querySelectorAll('[data-testid="inbox-row"], [data-testid="task-row"]')[n - 1]?.scrollIntoView({ block: "nearest" });
    void showCard(t.id);
  }
  e.preventDefault();
  return true;
}

function onKey(e: KeyboardEvent): void {
  const el = e.target as HTMLElement;
  // ⌘F / Ctrl+F: the search box, instead of the browser's find, wherever the cursor is
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") return e.preventDefault(), focusSearch();
  if (onDigit(e, el)) return;
  // ⌘↵ is Enter under another name here; no other key takes a modifier
  if (isField(el) || e.altKey || ((e.metaKey || e.ctrlKey) && e.key !== "Enter")) return;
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
  // a plain Enter on a button presses that button; ⌘↵ is the main one even there (a picked list row keeps the focus)
  else if (e.key === "Enter" && !question && (el.tagName !== "BUTTON" || e.metaKey || e.ctrlKey)) e.preventDefault(), pressMain(t.id);
  else if (/^[a-g]$/.test(e.key) && question && questionOf(ask!).opts[e.key.charCodeAt(0) - 97]) void act(t, "go", "", e.key.charCodeAt(0) - 97);
}

/**
 * Esc closes the board's peek. It listens on the window, after everything on the page: a dialog, menu or tooltip
 * on top has taken the press by then (defaultPrevented). In a field it only leaves the field, so that a
 * half-typed comment is not lost with the card.
 */
function onEscape(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
  const el = e.target as HTMLElement;
  if (isField(el)) return el.blur();
  if (S.view === "board" && S.cur) set({ cur: null });
}

export function useKeys(): void {
  useEffect(() => {
    document.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onEscape);
    };
  }, []);
}
