-- 1 = the person put the task in In Progress by hand: the runner does not start an agent on it.
ALTER TABLE tasks ADD COLUMN held_by_hand INTEGER NOT NULL DEFAULT 0;
