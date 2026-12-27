-- New features default to off for existing projects and existing keys keep their access.
ALTER TABLE api_keys ADD COLUMN scope TEXT NOT NULL DEFAULT 'full' CHECK(scope IN ('full','read','send','test'));
ALTER TABLE contacts ADD COLUMN explicit_topics_only INTEGER NOT NULL DEFAULT 0 CHECK(explicit_topics_only IN (0,1));

CREATE TABLE project_members (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK(role IN ('viewer','editor','support')),
  PRIMARY KEY (product_id,email)
);
CREATE INDEX member_email ON project_members(email);

CREATE TABLE project_features (
  product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  tracking INTEGER NOT NULL DEFAULT 0,
  delivery TEXT NOT NULL DEFAULT 'ses' CHECK(delivery IN ('ses','resend')),
  webhook INTEGER NOT NULL DEFAULT 0,
  stripe INTEGER NOT NULL DEFAULT 0,
  signup_topic TEXT,
  widget_origin TEXT,
  chat INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE message_engagement (
  message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  opened_at INTEGER,
  clicked_at INTEGER
);
CREATE INDEX engagement_project ON message_engagement(product_id);
CREATE TABLE outbound_hooks (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  due_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  result TEXT
);
CREATE INDEX hooks_due ON outbound_hooks(due_at);
CREATE TRIGGER hook_after_send AFTER INSERT ON messages
WHEN NEW.status NOT IN ('simulated','queued') AND EXISTS (SELECT 1 FROM project_features WHERE product_id=NEW.product_id AND webhook=1)
BEGIN
  INSERT INTO outbound_hooks(id,product_id,message_id,status,created_at,due_at)
  VALUES(lower(hex(randomblob(16))),NEW.product_id,NEW.id,NEW.status,NEW.updated_at,NEW.updated_at);
END;
CREATE TRIGGER hook_after_status AFTER UPDATE OF status ON messages
WHEN NEW.status <> OLD.status AND NEW.status NOT IN ('simulated','queued') AND EXISTS (SELECT 1 FROM project_features WHERE product_id=NEW.product_id AND webhook=1)
BEGIN
  INSERT INTO outbound_hooks(id,product_id,message_id,status,created_at,due_at)
  VALUES(lower(hex(randomblob(16))),NEW.product_id,NEW.id,NEW.status,NEW.updated_at,NEW.updated_at);
END;
CREATE TABLE stripe_events (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY(product_id,event_id)
);
CREATE TABLE widget_limits (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL,
  expires INTEGER NOT NULL,
  calls INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(product_id,bucket)
);
CREATE TABLE signups (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires INTEGER NOT NULL,
  UNIQUE(product_id,topic,email)
);
CREATE TABLE chat_threads (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL, display_name TEXT NOT NULL, updated_at INTEGER NOT NULL, closed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX chats_project ON chat_threads(product_id,updated_at);
CREATE TABLE chat_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  agent TEXT, body TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX chat_entries_thread ON chat_entries(thread_id,id);
