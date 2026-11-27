// The state as a button: pick where the task goes (any state; the usual ones above the divider). Keyboard: Tab to it, Enter, arrows, Enter.
import type { Task } from "@swarm-board/core/types";
import { DropdownMenu, DropdownMenuDivider, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { movesFrom, type Lane } from "./board-model.ts";
import { StatusIcon } from "./icons.tsx";
import { moveTo } from "./store.ts";
import { COL_OF, stateLabel } from "./view.ts";

export function StateMenu({ t }: { t: Task }) {
  const label = t.landing ? "In Review(送信中)" : stateLabel(t.state.name);
  const { usual, others } = movesFrom(t);
  const item = (m: Lane) => <DropdownMenuItem key={m.col} icon={<StatusIcon col={m.col} />} label={m.title} onClick={() => void moveTo(t, m.col)} />;
  return (
    <DropdownMenu button={{ label, size: "sm", variant: "ghost", tooltip: "状態を変える", icon: <StatusIcon col={COL_OF[t.state.name]} /> }}>
      {usual.map(item)}
      <DropdownMenuDivider />
      {others.map(item)}
    </DropdownMenu>
  );
}
