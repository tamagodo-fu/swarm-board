// Status and priority icons after Linear: the shape says which, the colour helps. Words stay next to them where
// there is room; alone (cards, rows) the icon is named for screen readers.
// Colours: #bec2c8 / #f2c94c / #5e6ad2 are the state colours of Linear's own importer (linear/linear
// packages/import/src/importIssues.ts); the rest are close picks. Light mode uses darker shades to stay readable.
// Draft is orange, not Linear's grey: it waits for you to approve a definition.
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { PRIO, STATE_OF, stateLabel, type Col } from "./view.ts";

const styles = stylex.create({
  icon: { flexShrink: 0, verticalAlign: "middle" },
  define: { color: "light-dark(#d9480f, #ff8a4c)" },
  backlog: { color: "light-dark(#80858f, #bec2c8)" },
  todo: { color: "light-dark(#5f636b, #e2e2e2)" },
  doing: { color: "light-dark(#a67c00, #f2c94c)" },
  review: { color: "light-dark(#16804a, #4cb782)" },
  done: { color: "light-dark(#5e6ad2, #7d87e0)" },
  archive: { color: "light-dark(#7a8290, #8a94a3)" },
  urgent: { color: "light-dark(#c2600c, #f2994a)" },
  level: { color: "light-dark(#5f636b, #b4b8bf)" },
});

/** The same colours as fills, for the card's status dot: working is In Progress's yellow, a question to you is Draft's orange. */
export const dotStyles = stylex.create({
  working: { backgroundColor: "light-dark(#a67c00, #f2c94c)" },
  yourTurn: { backgroundColor: "light-dark(#d9480f, #ff8a4c)" },
});

const ring = <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />;
const disc = <circle cx="7" cy="7" r="6.5" fill="currentColor" />;
/** A mark cut into a filled disc, in the page's own background colour. */
const mark = (d: string) => <path d={d} fill="none" stroke="var(--color-background-surface, Canvas)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />;

const STATUS: Record<Col, ReactNode> = {
  define: <>{ring}<path d="M4 7h6M8 5l2 2-2 2" fill="none" stroke="currentColor" strokeWidth="1.3" /></>,
  backlog: <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2.32" />,
  todo: ring,
  doing: <>{ring}<path d="M7 3.5a3.5 3.5 0 0 1 0 7Z" fill="currentColor" /></>,
  review: <>{ring}<path d="M7 7V3.5A3.5 3.5 0 1 1 3.5 7Z" fill="currentColor" /></>,
  done: <>{disc}{mark("M4.2 7.2l2 2 3.6-4")}</>,
  archive: <>{disc}{mark("M4.8 4.8l4.4 4.4M9.2 4.8 4.8 9.2")}</>,
};

export function StatusIcon({ col }: { col: Col }) {
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" data-testid="status-icon" data-state={col} {...stylex.props(styles.icon, styles[col])}>
      {STATUS[col]}
    </svg>
  );
}

/** A state as the board names it: its icon, then its word. */
export function StateLabel({ col }: { col: Col }) {
  return (
    <HStack gap={1} vAlign="center" {...({ "data-testid": "state-label" } as object)}>
      <StatusIcon col={col} />
      <Text type="supporting">{stateLabel(STATE_OF[col])}</Text>
    </HStack>
  );
}

/** Bars filled for High (3), Medium (2), Low (1); the rest stay faint. */
const bars = (filled: number) =>
  [0, 1, 2].map((i) => <rect key={i} x={1.5 + i * 4} y={8 - i * 3} width="3" height={5 + i * 3} rx="0.8" fill="currentColor" opacity={i < filled ? 1 : 0.3} />);

const PRIORITY: ReactNode[] = [
  [0, 1, 2].map((i) => <rect key={i} x={1.5 + i * 4} y="6.2" width="3" height="1.6" rx="0.5" fill="currentColor" />),
  <>
    <rect x="1" y="1" width="12" height="12" rx="2.5" fill="currentColor" />
    {mark("M7 4v3.6M7 10.2v.1")}
  </>,
  bars(3),
  bars(2),
  bars(1),
];

export function PriorityIcon({ priority }: { priority: number }) {
  const name = priority === 0 ? PRIO[0]! : `優先度: ${PRIO[priority]}`;
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" role="img" aria-label={name} data-testid="priority-icon" {...stylex.props(styles.icon, priority === 1 ? styles.urgent : styles.level)}>
      <title>{name}</title>
      {PRIORITY[priority]}
    </svg>
  );
}
