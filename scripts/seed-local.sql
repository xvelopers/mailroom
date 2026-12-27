-- Demo records for the local dashboard only. Mailroom does not send anything here.
INSERT OR IGNORE INTO products (id, slug, name, domain, from_name, created_at, updated_at) VALUES
  ('demo-fieldwork', 'demo-fieldwork', 'Fieldwork', 'fieldwork.example', 'Fieldwork', unixepoch() * 1000, unixepoch() * 1000),
  ('demo-northstar', 'demo-northstar', 'Northstar', 'northstar.example', 'Northstar', unixepoch() * 1000, unixepoch() * 1000),
  ('demo-studio', 'demo-studio', 'Studio Notes', 'studionotes.example', 'Studio Notes', unixepoch() * 1000, unixepoch() * 1000);

INSERT OR IGNORE INTO identities (id, product_id, stream, domain, mail_from_domain, verified, dkim_status, mail_from_status, created_at)
SELECT p.id || '-' || s.stream, p.id, s.stream, s.stream || '.' || p.domain, 'bounce.' || s.stream || '.' || p.domain,
       p.id != 'demo-studio' OR s.stream = 'auth',
       CASE WHEN p.id != 'demo-studio' OR s.stream = 'auth' THEN 'SUCCESS' ELSE 'PENDING' END,
       CASE WHEN p.id != 'demo-studio' OR s.stream = 'auth' THEN 'SUCCESS' ELSE 'PENDING' END, unixepoch() * 1000
FROM products p CROSS JOIN (SELECT 'auth' AS stream UNION ALL SELECT 'updates') s
WHERE p.id IN ('demo-fieldwork', 'demo-northstar', 'demo-studio');

INSERT OR IGNORE INTO templates (id, product_id, key, name, stream, created_at, updated_at)
SELECT p.id || '-welcome', p.id, 'welcome', 'Welcome email', 'updates', unixepoch() * 1000, unixepoch() * 1000
FROM products p WHERE p.id IN ('demo-fieldwork', 'demo-northstar', 'demo-studio');

INSERT OR IGNORE INTO template_variants (id, template_id, locale, subject, html, updated_at)
SELECT t.id || '-en', t.id, 'en', 'Welcome to {{ product.name }}',
       '<p>Hi {{ user.first_name | "there" }},</p><p>Welcome to {{ product.name }}.</p>', unixepoch() * 1000
FROM templates t WHERE t.id IN ('demo-fieldwork-welcome', 'demo-northstar-welcome', 'demo-studio-welcome');

WITH RECURSIVE calendar(day) AS (
  SELECT 0 UNION ALL SELECT day + 1 FROM calendar WHERE day < 29
), counter(number) AS (
  SELECT 1 UNION ALL SELECT number + 1 FROM counter WHERE number < 120
), fixtures AS (
  SELECT day, number, (unixepoch() - (day * 86400) - (number * 47)) * 1000 AS time,
    CASE WHEN number % 5 = 0 THEN 'demo-studio' WHEN number % 3 = 0 THEN 'demo-fieldwork' ELSE 'demo-northstar' END AS product,
    CASE WHEN (number + day * 2) % 9 < 5 THEN 'auth' ELSE 'updates' END AS stream
  FROM calendar CROSS JOIN counter
  WHERE number <= CASE day % 7 WHEN 0 THEN 81 WHEN 1 THEN 66 WHEN 2 THEN 105 WHEN 3 THEN 77 WHEN 4 THEN 94 WHEN 5 THEN 51 ELSE 63 END
)
INSERT OR IGNORE INTO messages (id, product_id, stream, template_key, to_email, subject, status, created_at, updated_at)
SELECT 'demo-message-' || day || '-' || number, product, stream,
       CASE WHEN stream = 'updates' THEN 'welcome' WHEN number % 2 = 0 THEN 'password-reset' ELSE 'sign-in' END,
       CASE number % 4 WHEN 0 THEN 'alex' WHEN 1 THEN 'sam' WHEN 2 THEN 'morgan' ELSE 'jordan' END || '@example.test',
       CASE WHEN stream = 'updates' THEN 'Welcome to ' || p.name WHEN number % 2 = 0 THEN 'Reset your password' ELSE 'Your sign-in link' END,
       CASE WHEN number % 67 = 0 THEN 'bounced' WHEN day = 0 AND number IN (2, 5) THEN 'sent' ELSE 'delivered' END,
       time, time
FROM fixtures JOIN products p ON p.id = product;
