-- Setup links: a dashboard sign-in link locked to one product, for whoever runs the app or its DNS.
-- They see that product's DNS records and status and manage its API keys; nothing else.
CREATE TABLE setup_links (
  token_hash TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX setup_links_expires ON setup_links(expires_at);

-- NULL = full dashboard (an allowed email). Set = a setup-link session for that product only.
ALTER TABLE sessions ADD COLUMN product_id TEXT REFERENCES products(id) ON DELETE CASCADE;
