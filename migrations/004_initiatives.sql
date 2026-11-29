-- Goals (a read-only copy of an outside source) become Initiatives, owned by this ledger.
-- Existing goals turn into imported initiatives under the same key, so task links carry over.
ALTER TABLE orgs ADD COLUMN initiative_seq INTEGER NOT NULL DEFAULT 0;

CREATE TABLE initiatives (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  owner TEXT,
  status TEXT,
  target_date TEXT,
  parent_key TEXT,
  imported INTEGER NOT NULL DEFAULT 0,
  missing_since TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, key)
);

CREATE TABLE initiative_projects (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  initiative_key TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  PRIMARY KEY (org_id, initiative_key, project_id)
);

CREATE TABLE initiative_updates (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  initiative_key TEXT NOT NULL,
  health TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL,
  author_kind TEXT NOT NULL,
  author_name TEXT NOT NULL,
  changes TEXT NOT NULL,
  snapshot TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  posted_at TEXT,
  posted_seq INTEGER
);
CREATE INDEX initiative_updates_key ON initiative_updates (org_id, initiative_key);

INSERT INTO initiatives (org_id, key, name, description, parent_key, imported, created_at, updated_at)
SELECT org_id, key, statement, COALESCE('Milestone: ' || milestone, ''), COALESCE(parent_key, objective_key), 1, synced_at, synced_at
FROM goals;

-- a task may point at a goal that has since left the source: keep the link, marked as gone
INSERT INTO initiatives (org_id, key, name, description, imported, missing_since, created_at, updated_at)
SELECT t.org_id, t.goal_key, t.goal_key, '', 1, MAX(t.updated_at), MIN(t.created_at), MAX(t.updated_at)
FROM tasks t
WHERE t.goal_key IS NOT NULL AND NOT EXISTS (SELECT 1 FROM initiatives i WHERE i.org_id = t.org_id AND i.key = t.goal_key)
GROUP BY t.org_id, t.goal_key;

ALTER TABLE tasks RENAME COLUMN goal_key TO initiative_key;

DROP TABLE goals;
