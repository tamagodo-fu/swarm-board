-- swarm-board schema. Portable between SQLite and Postgres:
-- times are UTC ISO-8601 TEXT, JSON is TEXT, booleans are INTEGER 0/1.

CREATE TABLE orgs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  task_seq INTEGER NOT NULL DEFAULT 0,
  event_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, name)
);

CREATE TABLE goals (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  key TEXT NOT NULL,
  type TEXT NOT NULL,
  kind TEXT,
  parent_key TEXT,
  objective_key TEXT,
  statement TEXT NOT NULL,
  milestone TEXT,
  source TEXT NOT NULL,
  version TEXT,
  synced_at TEXT NOT NULL,
  PRIMARY KEY (org_id, key)
);

CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  config TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, name)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  identifier TEXT NOT NULL UNIQUE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  state_name TEXT NOT NULL,
  state_type TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  estimate DOUBLE PRECISION,
  due_date TEXT,
  assignee TEXT,
  delegate TEXT,
  goal_key TEXT,
  project_id TEXT REFERENCES projects(id),
  labels TEXT NOT NULL,
  parent_id TEXT REFERENCES tasks(id),
  attachments TEXT NOT NULL,
  snoozed_until_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  canceled_at TEXT,
  archived_at TEXT,
  state_changed_at TEXT NOT NULL,
  definition TEXT,
  premises TEXT NOT NULL,
  output TEXT,
  drafting INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (org_id, number)
);
CREATE INDEX tasks_org_state ON tasks (org_id, state_name);

CREATE TABLE task_relations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  type TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  related_task_id TEXT NOT NULL REFERENCES tasks(id),
  created_at TEXT NOT NULL,
  UNIQUE (type, task_id, related_task_id)
);
CREATE INDEX task_relations_related ON task_relations (related_task_id);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  task_id TEXT REFERENCES tasks(id),
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  body TEXT NOT NULL,
  data TEXT NOT NULL,
  undoable INTEGER NOT NULL DEFAULT 0,
  undoes_event_id TEXT REFERENCES events(id),
  created_at TEXT NOT NULL,
  UNIQUE (org_id, seq)
);
CREATE INDEX events_task ON events (task_id, seq);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  agent TEXT NOT NULL,
  herdr_workspace TEXT,
  herdr_pane TEXT,
  session_id TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX runs_task ON runs (task_id);

CREATE TABLE leases (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  agent TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT,
  release_reason TEXT
);
CREATE INDEX leases_task ON leases (task_id);

CREATE TABLE asks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  run_id TEXT REFERENCES runs(id),
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  answer TEXT,
  created_at TEXT NOT NULL,
  answered_at TEXT
);
CREATE INDEX asks_task ON asks (task_id);

CREATE TABLE grants (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  scope TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_ask_id TEXT REFERENCES asks(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX grants_task ON grants (task_id, scope);

CREATE TABLE effects (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  payload TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  not_before TEXT,
  approved_at TEXT,
  executed_at TEXT,
  result TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX effects_task ON effects (task_id);
CREATE INDEX effects_org_status ON effects (org_id, status);

CREATE TABLE handoffs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  text TEXT NOT NULL,
  source_event_ids TEXT NOT NULL,
  created_at TEXT NOT NULL,
  retired_at TEXT
);
CREATE INDEX handoffs_project ON handoffs (project_id);
