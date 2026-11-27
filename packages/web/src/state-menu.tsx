// The state as a button: pick where the task goes (the same moves as a drag). Keyboard: Tab to it, Enter, arrows, Enter.
import type { Task } from "@swarm-board/core/types";
import { DropdownMenu, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { movesFrom } from "./board-model.ts";
import { moveTo } from "./store.ts";
import { stateLabel } from "./view.ts";

export function StateMenu({ t }: { t: Task }) {
  const label = t.landing ? "In Review(送信中)" : stateLabel(t.state.name);
  return (
    <DropdownMenu button={{ label, size: "sm", variant: "ghost", tooltip: "状態を変える" }}>
      {movesFrom(t).map((m) => (
        <DropdownMenuItem key={m.col} label={m.title} onClick={() => void moveTo(t, m.col)} />
      ))}
    </DropdownMenu>
  );
}
