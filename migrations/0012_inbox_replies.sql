-- Keep private reply bodies out of the delivery log and product API.
-- One message per submission, with its SES status tracked by the existing webhook.
CREATE TABLE inbox_replies (
  message_id TEXT PRIMARY KEY NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  inbound_id TEXT NOT NULL REFERENCES inbound_messages(id) ON DELETE CASCADE,
  body TEXT NOT NULL
);
CREATE INDEX inbox_replies_inbound ON inbox_replies (inbound_id);
