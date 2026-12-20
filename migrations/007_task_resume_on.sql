-- On Hold with a day to go back to Todo (YYYY-MM-DD, the runner machine's local day). Only On Hold tasks have one.
ALTER TABLE tasks ADD COLUMN resume_on TEXT;
