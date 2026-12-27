CREATE TABLE product_sender_logos (
  product_id TEXT PRIMARY KEY NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  logo_url TEXT,
  certificate_url TEXT
);
