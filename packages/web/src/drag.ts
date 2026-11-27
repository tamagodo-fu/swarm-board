// Pointer drag between lanes (from the kanban-board template): the card follows the pointer, the lane under it is the target.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

const THRESHOLD = 4;

export interface DragState {
  id: string;
  /** Top-left of the floating card, in viewport coordinates. */
  x: number;
  y: number;
  width: number;
  /** The lane under the pointer. */
  over: string | null;
}

export function useDrag(onDrop: (id: string, lane: string) => void) {
  const [state, setState] = useState<DragState | null>(null);
  const lanes = useRef(new Map<string, HTMLElement>());
  const laneRefs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const teardown = useRef<(() => void) | null>(null);
  const dragged = useRef(false);

  useEffect(() => () => teardown.current?.(), []);

  const laneAt = (x: number, y: number): string | null => {
    for (const [key, el] of lanes.current) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return key;
    }
    return null;
  };

  const laneRef = (key: string) => {
    let cb = laneRefs.current.get(key);
    if (!cb) {
      cb = (el) => (el ? lanes.current.set(key, el) : lanes.current.delete(key));
      laneRefs.current.set(key, cb);
    }
    return cb;
  };

  const onPointerDown = (e: ReactPointerEvent, id: string) => {
    // A press in a popup (the card's state menu) reaches the card through React, not through the page: not a drag.
    if (e.button !== 0 || !(e.currentTarget as HTMLElement).contains(e.target as Node) || (e.target as HTMLElement).closest("button, a, input, textarea")) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    let over: string | null = null;
    dragged.current = false;

    const onMove = (ev: PointerEvent) => {
      if (!started && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < THRESHOLD) return;
      started = true;
      over = laneAt(ev.clientX, ev.clientY);
      setState({ id, x: ev.clientX - (sx - rect.left), y: ev.clientY - (sy - rect.top), width: rect.width, over });
    };
    const end = (commit: boolean) => {
      teardown.current?.();
      setState(null);
      if (started) {
        dragged.current = true;
        setTimeout(() => (dragged.current = false), 0);
      }
      if (commit && started && over) onDrop(id, over);
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    teardown.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      teardown.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  /** True right after a drag ends, so the release does not also open the card. */
  const justDragged = () => dragged.current;

  return { state, laneRef, onPointerDown, justDragged };
}
