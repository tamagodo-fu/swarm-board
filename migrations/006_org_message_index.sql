-- Search the conversation by event number without scanning task and other ledger events.
CREATE INDEX events_org_message_seq ON events (org_id, seq) WHERE type = 'org_message';
