-- Products: one per app you own. Each has one root domain.
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  default_locale TEXT NOT NULL DEFAULT 'en',
  from_name TEXT NOT NULL,
  auth_from_local TEXT NOT NULL DEFAULT 'no-reply',
  updates_from_local TEXT NOT NULL DEFAULT 'hello',
  reply_to TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- SES identities: always two per product: auth.<domain> and updates.<domain>.
CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  stream TEXT NOT NULL CHECK (stream IN ('auth','updates')),
  domain TEXT NOT NULL UNIQUE,
  mail_from_domain TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  dkim_status TEXT,
  mail_from_status TEXT,
  dns_records TEXT NOT NULL DEFAULT '[]',
  dns_pushed_at INTEGER,
  last_checked_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (product_id, stream)
);

-- API keys. product_id NULL = admin key (can manage every product).
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  product_id TEXT REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);

-- Templates are addressed by key (e.g. "password-reset"). Content lives in variants.
CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  stream TEXT NOT NULL CHECK (stream IN ('auth','updates')),
  topic TEXT,
  description TEXT,
  sample_data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (product_id, key)
);

-- One row per language (+ optional named variant, e.g. "b" for an A/B test).
CREATE TABLE template_variants (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  locale TEXT NOT NULL,
  variant TEXT NOT NULL DEFAULT 'default',
  subject TEXT NOT NULL,
  html TEXT,
  text TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE (template_id, locale, variant)
);

-- Topics: what a user can mute inside the updates stream.
CREATE TABLE topics (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  default_subscribed INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (product_id, key)
);

-- Contacts: the users of one product.
CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  external_id TEXT,
  email TEXT NOT NULL,
  locale TEXT,
  attributes TEXT NOT NULL DEFAULT '{}',
  unsubscribed_all INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (product_id, email)
);
CREATE UNIQUE INDEX contacts_external ON contacts(product_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE contact_topics (
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  subscribed INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (contact_id, topic)
);

-- Sequences: started by an event, stopped by exit events. Steps are relative:
-- each step's delay counts from the previous email (step 1: from enrollment).
CREATE TABLE sequences (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  trigger_event TEXT NOT NULL,
  exit_events TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  allow_reenroll INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (product_id, key)
);
CREATE INDEX sequences_trigger ON sequences(product_id, trigger_event);

CREATE TABLE sequence_steps (
  id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  delay_minutes INTEGER NOT NULL,
  template_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX steps_seq ON sequence_steps(sequence_id, position);

CREATE TABLE enrollments (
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
  updated_at INTEGER NOT NULL,
  UNIQUE (sequence_id, contact_id)
);
CREATE INDEX enrollments_due ON enrollments(status, next_run_at);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  contact_id TEXT,
  name TEXT NOT NULL,
  properties TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX events_product ON events(product_id, created_at);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  contact_id TEXT,
  stream TEXT NOT NULL,
  template_key TEXT,
  locale TEXT,
  variant TEXT,
  to_email TEXT NOT NULL,
  from_email TEXT,
  subject TEXT,
  status TEXT NOT NULL,
  ses_message_id TEXT,
  error TEXT,
  enrollment_id TEXT,
  step_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX messages_product ON messages(product_id, created_at);
CREATE INDEX messages_ses ON messages(ses_message_id);

-- product_id '*' = global (hard bounces). Otherwise per product (complaints, manual).
CREATE TABLE suppressions (
  product_id TEXT NOT NULL,
  email TEXT NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (product_id, email)
);

CREATE TABLE magic_links (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
