-- Id in the system a task was imported from (e.g. an id in an external tracker). Unique per org; NULL for native tasks.
ALTER TABLE tasks ADD COLUMN external_id TEXT;
CREATE UNIQUE INDEX tasks_org_external_id ON tasks (org_id, external_id);
