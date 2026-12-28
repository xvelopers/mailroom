-- Internal triggers share the same enrollments, waits, goals and delivery checks
-- as API events. @ is outside the public event-name alphabet.
CREATE TABLE flow_scans (
  sequence_id TEXT PRIMARY KEY REFERENCES sequences(id) ON DELETE CASCADE,
  segment_id TEXT NOT NULL REFERENCES audience_segments(id) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL DEFAULT 0,
  scheduled_at INTEGER,
  finished INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE flow_members (
  sequence_id TEXT NOT NULL REFERENCES flow_scans(sequence_id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY(sequence_id, contact_id)
);

-- A write-only view keeps enrollment and the originating change atomic, even
-- for CSV imports, account API updates, and overlapping cron executions.
CREATE VIEW flow_entries AS SELECT NULL AS sequence_id, NULL AS contact_id, NULL AS at, NULL AS run_id WHERE 0;
CREATE TRIGGER flow_enter INSTEAD OF INSERT ON flow_entries
BEGIN
  INSERT INTO enrollments(id, sequence_id, contact_id, status, enrolled_at, next_run_at, data, updated_at, goal_event, event_cursor)
  SELECT coalesce(NEW.run_id,'enr_' || lower(hex(randomblob(10)))), s.id, c.id, 'active',
    NEW.at, NEW.at + st.delay_minutes * 60000, '{}', NEW.at, s.goal_event, coalesce((SELECT max(rowid) FROM events),0)
  FROM sequences s JOIN contacts c ON c.product_id=s.product_id
  JOIN sequence_steps st ON st.sequence_id=s.id AND st.position=1
  WHERE s.id=NEW.sequence_id AND c.id=NEW.contact_id AND c.unsubscribed_all=0 AND s.status='active'
    AND (s.entry='every_time' OR NOT EXISTS (
      SELECT 1 FROM enrollments e WHERE e.contact_id=c.id AND e.sequence_id=s.id
        AND (e.status='active' OR s.allow_reenroll=0)
    ));
END;

CREATE TRIGGER flow_contact_created AFTER INSERT ON contacts
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT id, NEW.id, NEW.created_at FROM sequences
  WHERE product_id=NEW.product_id AND status='active' AND trigger_event='@created';
END;

CREATE TRIGGER flow_contact_updated AFTER UPDATE OF attributes,locale,email,external_id ON contacts
WHEN NEW.attributes IS NOT OLD.attributes OR NEW.locale IS NOT OLD.locale OR NEW.email IS NOT OLD.email OR NEW.external_id IS NOT OLD.external_id
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT id, NEW.id, NEW.updated_at FROM sequences
  WHERE product_id=NEW.product_id AND status='active' AND trigger_event='@updated';
END;

CREATE TRIGGER flow_subscribed_0 AFTER INSERT ON contact_topics
WHEN NEW.subscribed=1
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT s.id, NEW.contact_id, NEW.updated_at FROM sequences s JOIN contacts c ON c.product_id=s.product_id
  WHERE c.id=NEW.contact_id AND s.status='active' AND s.trigger_event='@topic:' || NEW.topic;
END;

CREATE TRIGGER flow_subscribed_1 AFTER UPDATE OF subscribed ON contact_topics
WHEN NEW.subscribed=1 AND OLD.subscribed=0
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT s.id, NEW.contact_id, NEW.updated_at FROM sequences s JOIN contacts c ON c.product_id=s.product_id
  WHERE c.id=NEW.contact_id AND s.status='active' AND s.trigger_event='@topic:' || NEW.topic;
END;

CREATE TRIGGER flow_opened_0 AFTER INSERT ON message_engagement
WHEN NEW.opened_at IS NOT NULL
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT s.id, m.contact_id, NEW.opened_at FROM messages m JOIN sequences s ON s.product_id=m.product_id
  WHERE m.product_id=NEW.product_id AND m.id=NEW.message_id AND s.status='active'
    AND m.stream='updates' AND s.trigger_event='@opened:' || m.template_key
    AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.id=m.enrollment_id AND e.sequence_id=s.id);
END;

CREATE TRIGGER flow_opened_1 AFTER UPDATE OF opened_at ON message_engagement
WHEN NEW.opened_at IS NOT NULL AND OLD.opened_at IS NULL
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT s.id, m.contact_id, NEW.opened_at FROM messages m JOIN sequences s ON s.product_id=m.product_id
  WHERE m.product_id=NEW.product_id AND m.id=NEW.message_id AND s.status='active'
    AND m.stream='updates' AND s.trigger_event='@opened:' || m.template_key
    AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.id=m.enrollment_id AND e.sequence_id=s.id);
END;

CREATE TRIGGER flow_clicked_0 AFTER INSERT ON message_engagement
WHEN NEW.clicked_at IS NOT NULL
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT s.id, m.contact_id, NEW.clicked_at FROM messages m JOIN sequences s ON s.product_id=m.product_id
  WHERE m.product_id=NEW.product_id AND m.id=NEW.message_id AND s.status='active'
    AND m.stream='updates' AND s.trigger_event='@clicked:' || m.template_key
    AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.id=m.enrollment_id AND e.sequence_id=s.id);
END;

CREATE TRIGGER flow_clicked_1 AFTER UPDATE OF clicked_at ON message_engagement
WHEN NEW.clicked_at IS NOT NULL AND OLD.clicked_at IS NULL
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT s.id, m.contact_id, NEW.clicked_at FROM messages m JOIN sequences s ON s.product_id=m.product_id
  WHERE m.product_id=NEW.product_id AND m.id=NEW.message_id AND s.status='active'
    AND m.stream='updates' AND s.trigger_event='@clicked:' || m.template_key
    AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.id=m.enrollment_id AND e.sequence_id=s.id);
END;
