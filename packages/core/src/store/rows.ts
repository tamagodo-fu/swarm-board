// Row → domain object mappers. Columns are snake_case TEXT/INTEGER (see migrations/).
import type { Row } from "../db/sql.ts";
import type {
  Agent,
  Ask,
  Effect,
  Goal,
  Grant,
  Handoff,
  Lease,
  Org,
  Project,
  Run,
  TaskEvent,
} from "../types.ts";
import { fromJson } from "./context.ts";

type R = Row & Record<string, any>;
const n = (v: unknown): number => Number(v);

export const toOrg = (r: R): Org => ({ id: r.id, key: r.key, name: r.name, createdAt: r.created_at });
export const toProject = (r: R): Project => ({ id: r.id, orgId: r.org_id, name: r.name, createdAt: r.created_at });
export const toAgent = (r: R): Agent => ({
  id: r.id,
  orgId: r.org_id,
  name: r.name,
  kind: r.kind,
  config: fromJson(r.config, {}),
  createdAt: r.created_at,
});
export const toGoal = (r: R): Goal => ({
  orgId: r.org_id,
  key: r.key,
  type: r.type,
  kind: r.kind,
  parentKey: r.parent_key,
  objectiveKey: r.objective_key,
  statement: r.statement,
  milestone: r.milestone,
  source: r.source,
  version: r.version,
  syncedAt: r.synced_at,
});
export const toLease = (r: R): Lease => ({
  id: r.id,
  orgId: r.org_id,
  taskId: r.task_id,
  runId: r.run_id,
  agent: r.agent,
  acquiredAt: r.acquired_at,
  expiresAt: r.expires_at,
  releasedAt: r.released_at,
  releaseReason: r.release_reason,
});
export const toRun = (r: R): Run => ({
  id: r.id,
  orgId: r.org_id,
  taskId: r.task_id,
  agent: r.agent,
  herdrWorkspace: r.herdr_workspace,
  herdrPane: r.herdr_pane,
  sessionId: r.session_id,
  status: r.status,
  startedAt: r.started_at,
  endedAt: r.ended_at,
});
export const toAsk = (r: R): Ask => ({
  id: r.id,
  orgId: r.org_id,
  taskId: r.task_id,
  runId: r.run_id,
  agent: r.agent,
  kind: r.kind,
  payload: fromJson(r.payload, {}),
  status: r.status,
  answer: fromJson(r.answer, null),
  createdAt: r.created_at,
  answeredAt: r.answered_at,
});
export const toGrant = (r: R): Grant => ({
  id: r.id,
  orgId: r.org_id,
  taskId: r.task_id,
  scope: r.scope,
  contentHash: r.content_hash,
  sourceAskId: r.source_ask_id,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
  revokedAt: r.revoked_at,
});
export const toEffect = (r: R): Effect => ({
  id: r.id,
  orgId: r.org_id,
  taskId: r.task_id,
  kind: r.kind,
  target: r.target,
  payload: fromJson(r.payload, {}),
  contentHash: r.content_hash,
  status: r.status,
  notBefore: r.not_before,
  approvedAt: r.approved_at,
  executedAt: r.executed_at,
  result: fromJson(r.result, null),
  error: r.error,
  createdAt: r.created_at,
});
export const toHandoff = (r: R): Handoff => ({
  id: r.id,
  orgId: r.org_id,
  project: r.project_name,
  text: r.text,
  sourceEventIds: fromJson(r.source_event_ids, []),
  createdAt: r.created_at,
  retiredAt: r.retired_at,
});
export const toEvent = (r: R): TaskEvent => ({
  id: r.id,
  orgId: r.org_id,
  taskId: r.task_id,
  seq: n(r.seq),
  type: r.type,
  actor: { kind: r.actor_kind, name: r.actor_name },
  body: r.body,
  data: fromJson(r.data, {}),
  undoable: n(r.undoable) === 1,
  undoesEventId: r.undoes_event_id,
  createdAt: r.created_at,
});
