// The frame (shell-side-nav): the rail on the left, the view on the right, toasts, keys and the help.
import { AppShell } from "@astryxdesign/core/AppShell";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Layout, LayoutContent, LayoutHeader } from "@astryxdesign/core/Layout";
import { HStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { Theme } from "@astryxdesign/core/theme";
import { useToast } from "@astryxdesign/core/Toast";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { MoonIcon, QuestionMarkCircleIcon } from "@heroicons/react/24/outline";
import { useEffect } from "react";
import { defaultThemeSlug, themes } from "./astryx-themes.ts";
import { BoardView } from "./board.tsx";
import { Help } from "./help.tsx";
import { InboxView } from "./inbox.tsx";
import { InitiativesView } from "./initiatives.tsx";
import { useKeys } from "./keys.ts";
import { Rail, VIEW_NAME } from "./rail.tsx";
import { onToast, S, set, toggleMode, useStore } from "./store.ts";
import { PulseView } from "./pulse.tsx";
import { Search } from "./search.tsx";

function Toasts() {
  const show = useToast();
  useEffect(() => onToast((m) => show({ body: m, uniqueID: "sb" })), [show]);
  return null;
}

function Header() {
  const crumb = [S.org?.name ?? "", VIEW_NAME[S.view], S.view === "board" ? S.boardProj : ""].filter(Boolean).join(" / ");
  return (
    <LayoutHeader hasDivider padding={2}>
      <Toolbar
        label="画面の操作"
        startContent={<Text type="label">{crumb}</Text>}
        endContent={
          <HStack gap={2} vAlign="center">
            <Search />
            <StatusDot variant={S.live ? "success" : "neutral"} label={S.live ? "live" : "offline"} tooltip="DB の変化をその場で受け取っています" />
            <Text type="supporting" color="secondary">live</Text>
            <IconButton variant="ghost" size="sm" label="ヘルプ(?)" icon={<Icon icon={QuestionMarkCircleIcon} size="sm" />} onClick={() => set({ helpOpen: !S.helpOpen })} />
            <IconButton variant="ghost" size="sm" label="ライト / ダーク" icon={<Icon icon={MoonIcon} size="sm" />} onClick={toggleMode} />
          </HStack>
        }
      />
    </LayoutHeader>
  );
}

function Main() {
  useKeys();
  const view = { queue: <InboxView />, board: <BoardView />, initiatives: <InitiativesView />, pulse: <PulseView /> }[S.view];
  return (
    <AppShell sideNav={<Rail />}>
      <Layout height="fill" header={<Header />} content={<LayoutContent padding={0} isScrollable={false}>{view}</LayoutContent>} />
      <Help />
      <Toasts />
    </AppShell>
  );
}

export function App() {
  useStore();
  return (
    <Theme theme={themes[defaultThemeSlug]} mode={S.mode}>
      <Main />
    </Theme>
  );
}
