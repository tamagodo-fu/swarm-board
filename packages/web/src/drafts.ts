// Browser drafts for task comments and instructions.
import { useLayoutEffect, useRef, useState } from "react";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const PREFIX = "swarm-board:draft:";

export const draftKey = (field: string, id: string) => `${field}:${id}`;

export function createDrafts(storage: Store | undefined) {
  return {
    get(key: string): string {
      try {
        return storage?.getItem(PREFIX + key) ?? "";
      } catch {
        return "";
      }
    },
    set(key: string, text: string): void {
      try {
        if (text) storage?.setItem(PREFIX + key, text);
        else storage?.removeItem(PREFIX + key);
      } catch {
        // storage full or blocked: the draft is just not kept
      }
    },
  };
}

function browserStorage(name: "localStorage" | "sessionStorage"): Storage | undefined {
  try {
    return globalThis[name];
  } catch {
    return undefined;
  }
}

const drafts = createDrafts(browserStorage("localStorage"));
const instructions = createDrafts(browserStorage("sessionStorage"));

/** A task comment can be reopened until it is sent. */
export function useDraft(key: string): [string, (v: string) => void] {
  const [v, setV] = useState(() => drafts.get(key));
  return [
    v,
    (next) => {
      setV(next);
      drafts.set(key, next);
    },
  ];
}

/** One draft per instruction field and tab. Key the field by scope so leaving the turn discards it. */
export function useInstructionDraft(field: "compose" | "instruct", scope: string | null) {
  const prefix = `${scope}\n`;
  const read = () => {
    const saved = instructions.get(field);
    return scope && saved.startsWith(prefix) ? saved.slice(prefix.length) : "";
  };
  const [value, setValue] = useState(read);
  const latest = useRef(value);
  const active = useRef(false);
  const sending = useRef(false);

  useLayoutEffect(() => {
    if (!scope) return;
    active.current = true;
    if (!instructions.get(field).startsWith(prefix)) instructions.set(field, "");
    return () => {
      active.current = false;
      if (instructions.get(field).startsWith(prefix)) instructions.set(field, "");
    };
  }, [field, prefix, scope]);

  const update = (next: string) => {
    latest.current = next;
    setValue(next);
    instructions.set(field, next ? prefix + next : "");
  };
  const submit = async (send: (isCurrent: () => boolean) => Promise<boolean>) => {
    if (!active.current || sending.current) return;
    sending.current = true;
    const submitted = latest.current;
    try {
      if (await send(() => active.current) && active.current && latest.current === submitted) update("");
    } finally {
      sending.current = false;
    }
  };
  return { value, update, submit };
}
