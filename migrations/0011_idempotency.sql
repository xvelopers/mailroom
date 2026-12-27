-- A reserved key has a NULL response until its owner finishes. Never store request payloads here.
CREATE TABLE idempotency_keys (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  operation TEXT NOT NULL CHECK (operation IN ('send', 'events')),
  key_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_enc TEXT,
  status INTEGER,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (product_id, operation, key_hash)
);
CREATE INDEX idempotency_expiry ON idempotency_keys(expires_at);
