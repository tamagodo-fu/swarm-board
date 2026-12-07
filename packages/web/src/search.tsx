// The search box in the top bar: always there, ⌘F / Ctrl+F puts the cursor in it. It matches the tasks the screen
// already holds (search-model.ts), so a search calls nothing outside and costs nothing.
import { List, ListItem } from "@astryxdesign/core/List";
import { Popover } from "@astryxdesign/core/Popover";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState } from "react";
import { openInBoard } from "./item-card.tsx";
import { searchTasks } from "./search-model.ts";
import { S } from "./store.ts";
import { stateLabel } from "./view.ts";

const tid = (id: string) => ({ "data-testid": id }) as object;
const INPUT = 'input[data-testid="search"]';

/** ⌘F: the cursor goes to the search box with the old words selected. */
export function focusSearch(): void {
  const input = document.querySelector<HTMLInputElement>(INPUT);
  input?.focus();
  input?.select();
}

export function Search() {
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState(false);
  const hits = searchTasks(S.tasks, query);
  const open = !!query.trim() && !closed;
  const pick = (id: string) => {
    setQuery("");
    void openInBoard(id);
  };
  const results = hits.length ? (
    <List density="compact" {...tid("search-results")}>
      {hits.map((t) => (
        <ListItem
          key={t.id}
          itemKey={t.id}
          label={`${t.identifier} ${t.title}`}
          description={`${stateLabel(t.state.name)}${t.project ? ` · ${t.project}` : ""}`}
          onClick={() => pick(t.id)}
          {...tid("search-hit")}
        />
      ))}
    </List>
  ) : (
    <Text color="secondary" {...tid("search-none")}>見つかりません</Text>
  );
  return (
    <Popover label="検索結果" placement="below" alignment="end" width="28rem" padding={1} isModal={false} hasAutoFocus={false} hasCloseButton={false} isOpen={open} onOpenChange={(o) => setClosed(!o)} content={results}>
      <TextInput
        label="タスクを検索"
        isLabelHidden
        size="sm"
        type="search"
        startIcon="search"
        width="18rem"
        placeholder="タスクを検索(⌘F)"
        value={query}
        hasClear
        onChange={(v) => (setQuery(v), setClosed(false))}
        onEnter={() => hits[0] && pick(hits[0].id)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query) (e.preventDefault(), setQuery(""));
        }}
        {...tid("search")}
      />
    </Popover>
  );
}
