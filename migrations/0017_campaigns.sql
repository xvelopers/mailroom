CREATE TABLE audience_segments (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (product_id, name)
);

-- Freeze the reviewed content and filters even if a template or segment changes.
CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  segment_name TEXT NOT NULL,
  filters TEXT NOT NULL,
  template_key TEXT NOT NULL,
  content TEXT NOT NULL,
  variant_a TEXT NOT NULL,
  variant_b TEXT,
  goal TEXT,
  track INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','scheduled','running','completed','cancelled')),
  scheduled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX campaigns_project ON campaigns(product_id, created_at);
CREATE INDEX campaigns_due ON campaigns(status, scheduled_at);

CREATE TABLE campaign_recipients (
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  variant TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','excluded','sending','sent','failed','suppressed','cancelled','uncertain')),
  reason TEXT,
  message_id TEXT UNIQUE,
  claimed_at INTEGER,
  PRIMARY KEY(campaign_id, contact_id),
  UNIQUE(campaign_id, email)
);
CREATE INDEX campaign_pending ON campaign_recipients(campaign_id, status, contact_id);
CREATE INDEX campaign_claims ON campaign_recipients(status, claimed_at);
CREATE INDEX campaign_conversions ON campaign_recipients(contact_id, status, claimed_at);
CREATE INDEX segment_activity ON messages(product_id, contact_id, created_at);

-- A single shared sending budget across projects and overlapping cron executions.
CREATE TABLE campaign_clock (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  next_at INTEGER NOT NULL
);
INSERT INTO campaign_clock VALUES (1, 0);
