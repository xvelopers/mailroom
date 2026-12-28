-- Keep existing message receipts and their foreign keys untouched.
ALTER TABLE campaigns ADD COLUMN progress_batch INTEGER NOT NULL DEFAULT 0;
CREATE TABLE campaign_hooks (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  counts TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  due_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  result TEXT
);
CREATE INDEX campaign_hooks_due ON campaign_hooks(due_at);

-- Freeze counts in the same transaction as the state change. No email addresses,
-- template content or other recipient data are sent to the webhook.
CREATE TRIGGER campaign_progress AFTER UPDATE OF progress_batch, status ON campaigns
WHEN ((NEW.status IN ('completed','cancelled') AND NEW.status<>OLD.status)
  OR (NEW.status='running' AND NEW.progress_batch>OLD.progress_batch))
  AND EXISTS (SELECT 1 FROM project_features WHERE product_id=NEW.product_id AND webhook=1)
BEGIN
  INSERT INTO campaign_hooks(id,product_id,campaign_id,status,counts,created_at,due_at)
  SELECT lower(hex(randomblob(16))),NEW.product_id,NEW.id,
    CASE WHEN NEW.status='running' THEN 'progress' ELSE NEW.status END,
    json_object(
      'batch',NEW.progress_batch, 'total',count(*),
      'pending',count(*) FILTER(WHERE status IN ('pending','sending') AND NEW.status<>'cancelled'),
      'sent',count(*) FILTER(WHERE status='sent'),
      'failed',count(*) FILTER(WHERE status='failed'),
      'excluded',count(*) FILTER(WHERE status='excluded'),
      'skipped',count(*) FILTER(WHERE status='suppressed'),
      'uncertain',count(*) FILTER(WHERE status='uncertain'),
      'cancelled',count(*) FILTER(WHERE status='cancelled' OR (status='pending' AND NEW.status='cancelled')),
      'in_flight',count(*) FILTER(WHERE status='sending' AND NEW.status='cancelled')
    ), NEW.updated_at, NEW.updated_at
  FROM campaign_recipients WHERE campaign_id=NEW.id;
END;
