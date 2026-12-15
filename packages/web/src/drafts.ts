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

/**
 * The line to the Chief of Staff, one per org and tab: it stays until it is sent. What happens on screen
 * meanwhile (a new card, another pick, another view) never discards it.
 */
export function useMessageDraft(orgId: string | null) {
  const key = draftKey("compose", orgId ?? "");
  const [value, setValue] = useState(() => instructions.get(key));
  const latest = useRef(value);
  const sending = useRef(false);

  const update = (next: string) => {
    latest.current = next;
    setValue(next);
    instructions.set(key, next);
  };
  const submit = async (send: () => Promise<boolean>) => {
    if (!orgId || sending.current) return;
    sending.current = true;
    const submitted = latest.current;
    try {
      if ((await send()) && latest.current === submitted) update("");
    } finally {
      sending.current = false;
    }
  };
  return { value, update, submit };
}

/** One instruction draft per tab. Key the field by scope so leaving the turn discards it. */
export function useInstructionDraft(scope: string) {
  const field = "instruct";
  const prefix = `${scope}\n`;
  const read = () => {
    const saved = instructions.get(field);
    return saved.startsWith(prefix) ? saved.slice(prefix.length) : "";
  };
  const [value, setValue] = useState(read);
  const latest = useRef(value);
  const active = useRef(false);
  const sending = useRef(false);

  useLayoutEffect(() => {
    active.current = true;
    if (!instructions.get(field).startsWith(prefix)) instructions.set(field, "");
    return () => {
      active.current = false;
      if (instructions.get(field).startsWith(prefix)) instructions.set(field, "");
    };
  }, [prefix]);

  const update = (next: string) => {
    latest.current = next;
    setValue(next);
    instructions.set(field, next ? prefix + next : "");
  };
  const submit = async (send: () => Promise<boolean>) => {
    if (!active.current || sending.current) return;
    sending.current = true;
    const submitted = latest.current;
    try {
      if ((await send()) && active.current && latest.current === submitted) update("");
    } finally {
      sending.current = false;
    }
  };
  return { value, update, submit };
}
