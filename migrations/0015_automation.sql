-- Existing rows remain ordinary, top-level emails. A decision's children are
-- stored in preorder so existing template references and step IDs keep working.
ALTER TABLE sequence_steps ADD COLUMN parent_step_id TEXT;
ALTER TABLE sequence_steps ADD COLUMN branch TEXT CHECK (branch IN ('then', 'else'));
ALTER TABLE sequence_steps ADD COLUMN condition TEXT;
ALTER TABLE sequence_steps ADD COLUMN wait_event TEXT;
ALTER TABLE sequence_steps ADD COLUMN timeout_minutes INTEGER;

ALTER TABLE sequences ADD COLUMN goal_event TEXT;
-- Snapshot the goal per run. Editing the configured goal must not rewrite history.
ALTER TABLE enrollments ADD COLUMN goal_event TEXT;
ALTER TABLE enrollments ADD COLUMN converted_at INTEGER;
ALTER TABLE enrollments ADD COLUMN progress TEXT NOT NULL DEFAULT '{}';
ALTER TABLE enrollments ADD COLUMN advanced_at INTEGER;
ALTER TABLE enrollments ADD COLUMN waiting_event TEXT;
ALTER TABLE enrollments ADD COLUMN event_cursor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE enrollments ADD COLUMN lease_until INTEGER;
CREATE INDEX enrollment_goals ON enrollments(contact_id, goal_event, enrolled_at) WHERE goal_event IS NOT NULL;
CREATE INDEX enrollment_conversions ON enrollments(sequence_id, goal_event, converted_at);
CREATE INDEX events_for_wait ON events(product_id, contact_id, name, created_at);
