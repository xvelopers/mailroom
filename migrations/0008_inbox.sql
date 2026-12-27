-- Business inboxes: mail to any address at a project's own domain (hello@example.com),
-- received by Cloudflare Email Routing and handed to this Worker's email() handler.

-- One row per project that receives mail. Present = turned on.
CREATE TABLE inbox_domains (
  product_id TEXT PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  enabled_at INTEGER NOT NULL,
  routing_status TEXT,
  catch_all_ok INTEGER NOT NULL DEFAULT 0,
  last_checked_at INTEGER,
  last_error TEXT
);

-- The raw message lives in R2 (INBOX bucket, key r2_key); this row is what the list needs.
CREATE TABLE inbound_messages (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  -- Address it was sent to, and its local part without any +tag (hello, support, ...).
  to_address TEXT NOT NULL,
  mailbox TEXT NOT NULL,
  from_email TEXT NOT NULL,
  from_name TEXT,
  subject TEXT,
  snippet TEXT,
  message_id TEXT,
  attachments TEXT NOT NULL DEFAULT '[]',
  size INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  -- From Cloudflare's own Authentication-Results header: pass, fail, none, ... or NULL if absent.
  spf TEXT,
  dkim TEXT,
  dmarc TEXT,
  status TEXT NOT NULL DEFAULT 'inbox' CHECK (status IN ('inbox', 'archived', 'spam')),
  contact_id TEXT,
  read_at INTEGER,
  received_at INTEGER NOT NULL
);

CREATE INDEX inbound_messages_list ON inbound_messages (product_id, status, received_at DESC);
CREATE INDEX inbound_messages_thread ON inbound_messages (thread_id, received_at);
CREATE UNIQUE INDEX inbound_messages_message_id ON inbound_messages (product_id, message_id) WHERE message_id IS NOT NULL;
