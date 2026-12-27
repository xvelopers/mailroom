-- Declared events: the contract between an app and Mailroom. Unknown events are rejected.
CREATE TABLE event_types (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  -- Documentation only: attributes/properties the app sends with it, e.g. {"plan":"free | pro"}
  properties TEXT NOT NULL DEFAULT '{}',
  received_count INTEGER NOT NULL DEFAULT 0,
  last_received_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (product_id, name)
);

-- Sender per template (falls back to the product's settings).
ALTER TABLE templates ADD COLUMN from_name TEXT;
ALTER TABLE templates ADD COLUMN from_local TEXT;
ALTER TABLE templates ADD COLUMN reply_to TEXT;

-- Where the "manage emails" link in updates emails goes (the app's own page).
ALTER TABLE products ADD COLUMN preferences_url TEXT;

-- once: a person goes through it one time (onboarding).
-- every_time: each event starts its own run (e.g. a submission alert per submission).
ALTER TABLE sequences ADD COLUMN entry TEXT NOT NULL DEFAULT 'once';
-- Emails added to the end later also reach people who already finished.
ALTER TABLE sequences ADD COLUMN resume_completed INTEGER NOT NULL DEFAULT 0;

-- Pick this step's version from a user attribute, e.g. "onboarding_state".
ALTER TABLE sequence_steps ADD COLUMN variant_from TEXT;

-- Enrollments: drop the one-run-per-person rule so "every_time" sequences can run many times.
CREATE TABLE enrollments_new (
  id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active','completed','exited')),
  last_step_id TEXT,
  last_position INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER,
  enrolled_at INTEGER NOT NULL,
  next_run_at INTEGER,
  data TEXT NOT NULL DEFAULT '{}',
  exit_reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
INSERT INTO enrollments_new SELECT id, sequence_id, contact_id, status, last_step_id, last_position, last_sent_at, enrolled_at, next_run_at, data, exit_reason, attempts, updated_at FROM enrollments;
DROP TABLE enrollments;
ALTER TABLE enrollments_new RENAME TO enrollments;
CREATE INDEX enrollments_due ON enrollments(status, next_run_at);
CREATE INDEX enrollments_person ON enrollments(sequence_id, contact_id, status);
CREATE INDEX enrollments_contact ON enrollments(contact_id, status);
