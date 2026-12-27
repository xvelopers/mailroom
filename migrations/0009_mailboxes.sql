-- Addresses a project chose to receive mail at (hello@, ana@, ...). Mail to any other address at the domain is rejected.
CREATE TABLE mailboxes (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  -- The part before the @, lowercase, without a +tag.
  local_part TEXT NOT NULL,
  display_name TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (product_id, local_part)
);

-- Keep every address that has already received mail.
INSERT OR IGNORE INTO mailboxes (product_id, local_part, created_at)
SELECT DISTINCT product_id, mailbox, unixepoch() * 1000 FROM inbound_messages;
