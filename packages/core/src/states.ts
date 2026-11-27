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

/**
 * The usual route out of each state (mock `allowed`): the board offers these first. The human may still move
 * anywhere; an agent or the system moving a task is held to this table.
 */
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
