-- Signed sign-in links in templates: {{ login_url "/path" }}.
-- The base URL is plain config; the signing secret lives apart from `products` (which is
-- often returned whole) and is stored encrypted with APP_SECRET.
ALTER TABLE products ADD COLUMN login_base_url TEXT;

CREATE TABLE product_secrets (
  product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  login_secret_enc TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
