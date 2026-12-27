CREATE TABLE project_cloudflare_connections (
  product_id TEXT PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  credential_type TEXT NOT NULL CHECK (credential_type IN ('oauth', 'legacy')),
  status TEXT NOT NULL CHECK (status IN ('connected', 'select_zone', 'reconnect', 'disconnected')),
  connection_id TEXT NOT NULL,
  encrypted_tokens TEXT,
  token_expires_at INTEGER,
  account_id TEXT,
  account_name TEXT,
  zone_id TEXT UNIQUE,
  zone_name TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  verified_at INTEGER
);

CREATE TABLE project_cloudflare_oauth (
  product_id TEXT PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  state_hash TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE project_cloudflare_operations (
  product_id TEXT PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE project_inbox_relays (
  product_id TEXT PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  zone_id TEXT NOT NULL,
  worker_name TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  installed_at INTEGER NOT NULL
);

-- The Worker discovers zones in the configured account or connects them through project OAuth.
