-- Preserve the delivery classification so restoring trash never turns spam into trusted mail.
ALTER TABLE inbound_messages ADD COLUMN trashed_at INTEGER;
ALTER TABLE inbound_messages ADD COLUMN starred_at INTEGER;
ALTER TABLE inbound_messages ADD COLUMN snoozed_until INTEGER;
ALTER TABLE inbound_messages ADD COLUMN assignee TEXT;
ALTER TABLE inbound_messages ADD COLUMN tools_updated_at INTEGER;
CREATE INDEX inbox_tools_folder ON inbound_messages(product_id, trashed_at, status, received_at DESC);
CREATE INDEX inbox_assignee ON inbound_messages(product_id, assignee, received_at DESC);

-- Keep searchable text separate from list rows, including when a message is read by ID.
CREATE TABLE inbox_search (
  inbound_id TEXT PRIMARY KEY NOT NULL REFERENCES inbound_messages(id) ON DELETE CASCADE,
  body TEXT NOT NULL
);
CREATE TABLE inbox_labels (
  inbound_id TEXT NOT NULL REFERENCES inbound_messages(id) ON DELETE CASCADE,
  label TEXT COLLATE NOCASE NOT NULL,
  PRIMARY KEY(inbound_id, label)
);
CREATE TABLE inbox_notes (
  id TEXT PRIMARY KEY NOT NULL,
  inbound_id TEXT NOT NULL REFERENCES inbound_messages(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX inbox_notes_order ON inbox_notes(inbound_id, created_at);

CREATE TABLE inbox_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  inbound_id TEXT REFERENCES inbound_messages(id) ON DELETE CASCADE,
  from_email TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  rich INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX inbox_drafts_author ON inbox_drafts(product_id, author, updated_at DESC);
CREATE UNIQUE INDEX inbox_reply_draft ON inbox_drafts(product_id, author, inbound_id) WHERE inbound_id IS NOT NULL;

-- New mail, and attachment names/format for replies. Delivery logs never need the private body.
CREATE TABLE inbox_sent (
  message_id TEXT PRIMARY KEY NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT,
  rich INTEGER NOT NULL,
  files TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE inbox_snippets (
  id TEXT PRIMARY KEY NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reply','signature')),
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  UNIQUE(product_id, author, kind, name)
);
