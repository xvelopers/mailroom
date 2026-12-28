-- Keep a stable identity for preferences and delivery logs without enrolling
-- one-time recipients in the project's address book or its automated flows.
ALTER TABLE contacts ADD COLUMN campaign_only INTEGER NOT NULL DEFAULT 0 CHECK(campaign_only IN (0,1));
ALTER TABLE campaign_recipients ADD COLUMN audience_data TEXT;
ALTER TABLE campaigns ADD COLUMN audience_error TEXT;

DROP TRIGGER flow_enter;
DROP TRIGGER flow_contact_created;
DROP TRIGGER flow_contact_updated;
CREATE TRIGGER flow_enter INSTEAD OF INSERT ON flow_entries
BEGIN
  INSERT INTO enrollments(id, sequence_id, contact_id, status, enrolled_at, next_run_at, data, updated_at, goal_event, event_cursor)
  SELECT coalesce(NEW.run_id,'enr_' || lower(hex(randomblob(10)))), s.id, c.id, 'active',
    NEW.at, NEW.at + st.delay_minutes * 60000, '{}', NEW.at, s.goal_event, coalesce((SELECT max(rowid) FROM events),0)
  FROM sequences s JOIN contacts c ON c.product_id=s.product_id
  JOIN sequence_steps st ON st.sequence_id=s.id AND st.position=1
  WHERE s.id=NEW.sequence_id AND c.id=NEW.contact_id AND c.campaign_only=0 AND c.unsubscribed_all=0 AND s.status='active'
    AND (s.entry='every_time' OR NOT EXISTS (
      SELECT 1 FROM enrollments e WHERE e.contact_id=c.id AND e.sequence_id=s.id
        AND (e.status='active' OR s.allow_reenroll=0)
    ));
END;

CREATE TRIGGER flow_contact_created AFTER INSERT ON contacts
WHEN NEW.campaign_only=0
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT id, NEW.id, NEW.created_at FROM sequences
  WHERE product_id=NEW.product_id AND status='active' AND trigger_event='@created';
END;

CREATE TRIGGER flow_contact_updated AFTER UPDATE OF attributes,locale,email,external_id ON contacts
WHEN OLD.campaign_only=0 AND (NEW.attributes IS NOT OLD.attributes OR NEW.locale IS NOT OLD.locale OR NEW.email IS NOT OLD.email OR NEW.external_id IS NOT OLD.external_id)
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT id, NEW.id, NEW.updated_at FROM sequences
  WHERE product_id=NEW.product_id AND status='active' AND trigger_event='@updated';
END;

CREATE TRIGGER flow_contact_promoted AFTER UPDATE OF campaign_only ON contacts
WHEN OLD.campaign_only=1 AND NEW.campaign_only=0
BEGIN
  INSERT INTO flow_entries(sequence_id,contact_id,at)
  SELECT id, NEW.id, NEW.updated_at FROM sequences
  WHERE product_id=NEW.product_id AND status='active' AND trigger_event='@created';
END;
