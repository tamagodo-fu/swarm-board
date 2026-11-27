import type { StateName, StateType, WorkflowState } from "./types.ts";

export const STATE_TYPES: Record<StateName, StateType> = {
  Triage: "triage",
  Backlog: "backlog",
  Todo: "unstarted",
  "In Progress": "started",
  "In Review": "started",
  Done: "completed",
  Canceled: "canceled",
};

export const STATE_NAMES = Object.keys(STATE_TYPES) as StateName[];

export const stateOf = (name: StateName): WorkflowState => ({ name, type: STATE_TYPES[name] });

/** Moves a human may make on the board (mock `allowed`). Everything else is the runner's or the agent's. */
export const HUMAN_MOVES: Record<StateName, StateName[]> = {
  Triage: ["Todo", "Backlog", "Canceled"],
  Backlog: ["Todo", "Canceled"],
  Todo: ["Backlog", "Canceled"],
  "In Progress": ["Canceled"],
  "In Review": ["Done", "In Progress", "Canceled"],
  Done: ["Todo", "Canceled"],
  Canceled: ["Triage"],
};

export const isClosed = (name: StateName): boolean => name === "Done" || name === "Canceled";
