// The left rail: Org switcher (a dot when another org waits on you), Inbox / Board / Initiatives / Pulse, agents at work.
import { Avatar } from "@astryxdesign/core/Avatar";
import { Badge } from "@astryxdesign/core/Badge";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { SideNav, SideNavItem, SideNavSection } from "@astryxdesign/core/SideNav";
import { VStack } from "@astryxdesign/core/Stack";
import { FlagIcon, SignalIcon, InboxIcon, ViewColumnsIcon } from "@heroicons/react/24/outline";
import { connect } from "./live.ts";
import { isAll, ownOrgs, S, set, switchOrg, type View } from "./store.ts";

export const VIEW_NAME: Record<View, string> = { queue: "Inbox", board: "Board", initiatives: "Initiatives", pulse: "Pulse" };
/** The places of the side bar, from the top: ⌥1, ⌥2, … open them in this order. */
export const VIEWS: View[] = ["queue", "board", "initiatives", "pulse"];
export const openView = (v: View): void => set({ view: v, initiative: null });
const ICON = { queue: InboxIcon, board: ViewColumnsIcon, initiatives: FlagIcon, pulse: SignalIcon };

function OrgSwitch() {
  const o = S.org!;
  const others = !isAll() && ownOrgs().some((x) => x.id !== o.id && x.waiting > 0);
  return (
    <VStack {...({ "data-testid": "org-switch" } as object)}>
    <DropdownMenu
      button={{ label: o.name, variant: "ghost", width: "100%", icon: <Avatar name={o.key} size="xsm" shape="rounded" tooltip={false} /> }}
      items={S.orgs.map((x) => ({
        label: `${x.name}${x.id === o.id ? " ✓" : ""}`,
        description: x.waiting ? `あなた待ち ${x.waiting}` : undefined,
        onClick: () => void switchOrg(x.id).then(connect),
      }))}
      header={others ? <Badge variant="warning" label="他の Org にあなた待ちがあります" /> : undefined}
    />
    </VStack>
  );
}

export function Rail() {
  if (!S.org) return <SideNav><SideNavSection title="Org がありません">{null}</SideNavSection></SideNav>;
  const item = (v: View) => (
    <SideNavItem
      key={v}
      label={VIEW_NAME[v]}
      icon={ICON[v]}
      isSelected={S.view === v}
      onClick={() => openView(v)}
      endContent={v === "queue" && S.org!.waiting ? <Badge label={S.org!.waiting} /> : undefined}
      {...({ "data-testid": `nav-${v}` } as object)}
    />
  );
  return (
    <SideNav
      topContent={<OrgSwitch />}
    >
      <SideNavSection title="Menu" isHeaderHidden>
        {VIEWS.map(item)}
      </SideNavSection>
    </SideNav>
  );
}
