-- On Hold that goes back to Todo when the predecessors (task_relations 'blocks') are all finished.
ALTER TABLE tasks ADD COLUMN resume_after INTEGER NOT NULL DEFAULT 0;
