-- One opt-in for each project and browser. Ending the session or disconnecting
-- the inbox removes the subscription. Provider URLs and keys stay encrypted.
CREATE TABLE inbox_push (
  product_id TEXT NOT NULL REFERENCES inbox_domains(product_id) ON DELETE CASCADE,
  endpoint_hash TEXT NOT NULL,
  subscription_enc TEXT NOT NULL,
  auth_id TEXT REFERENCES auth_session(id) ON DELETE CASCADE,
  legacy_id TEXT REFERENCES sessions(id_hash) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  CHECK ((auth_id IS NULL) <> (legacy_id IS NULL)),
  PRIMARY KEY (product_id, endpoint_hash)
);
CREATE INDEX inbox_push_auth ON inbox_push(auth_id);
CREATE INDEX inbox_push_legacy ON inbox_push(legacy_id);
CREATE INDEX inbox_push_expiry ON inbox_push(expires_at);
