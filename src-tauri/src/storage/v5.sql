-- NULL keeps old rows unchanged and their serialized operation receipts stable.
ALTER TABLE tasks ADD COLUMN icon TEXT;
ALTER TABLE tasks ADD COLUMN hint TEXT;
ALTER TABLE tasks ADD COLUMN checklist TEXT;
PRAGMA user_version=5;
