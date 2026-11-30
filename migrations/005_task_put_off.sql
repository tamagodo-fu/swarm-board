-- 後回し: when the person put the task off. It stays at the end of the inbox and the runner's line until they act on it.
-- snoozed_until_at is no longer read (kept: undo data recorded before holds it).
ALTER TABLE tasks ADD COLUMN put_off_at TEXT;
-- A later the person has not acted on since stays put off. The comment written with it (the very next event,
-- in the same minute) does not count as acting on it.
UPDATE tasks SET put_off_at = (SELECT e.created_at FROM events e WHERE e.task_id = tasks.id AND e.type = 'snoozed' ORDER BY e.seq DESC LIMIT 1)
WHERE snoozed_until_at IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM events h
  JOIN events s ON s.task_id = h.task_id AND s.seq = (SELECT MAX(x.seq) FROM events x WHERE x.task_id = h.task_id AND x.type = 'snoozed')
  WHERE h.task_id = tasks.id AND h.actor_kind = 'human' AND h.seq > s.seq
    AND NOT (h.type = 'comment' AND h.seq = s.seq + 1 AND substr(h.created_at, 1, 16) = substr(s.created_at, 1, 16)));
