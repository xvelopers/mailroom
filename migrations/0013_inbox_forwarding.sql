-- Each envelope mailbox gets its own copy even when a sender uses one Message-ID for several recipients.
DROP INDEX inbound_messages_message_id;
CREATE UNIQUE INDEX inbound_messages_message_id ON inbound_messages(product_id, mailbox, message_id) WHERE message_id IS NOT NULL;

-- Changing the project domain clears inbox_domains. Do not retain destinations for a new domain.
CREATE TABLE inbox_forwards (
  product_id TEXT NOT NULL REFERENCES inbox_domains(product_id) ON DELETE CASCADE,
  mailbox TEXT NOT NULL,
  destination TEXT NOT NULL,
  last_message_id TEXT,
  last_status TEXT CHECK (last_status IN ('pending', 'forwarded', 'failed', 'skipped', 'relay_upgrade')),
  last_at INTEGER,
  PRIMARY KEY (product_id, mailbox, destination),
  FOREIGN KEY (product_id, mailbox) REFERENCES mailboxes(product_id, local_part) ON DELETE CASCADE
);
