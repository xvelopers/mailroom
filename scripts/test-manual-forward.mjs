import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

// Disposable local bindings. Intercept every SES request and use only fake credentials.
const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-manual-forward-'));
const originalFetch = globalThis.fetch;
try {
  const { DB, INBOX } = platform.env;
  const origin = 'https://mailroom.example';
  const env = {
    DB, INBOX, APP_URL: origin, APP_SECRET: 'test-secret', ALLOWED_EMAILS: 'admin@example.test',
    AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'us-east-1', SES_CONFIGURATION_SET: 'test',
  };
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  for (const migration of (await readdir('migrations')).sort()) {
    const source = await readFile(path.join('migrations', migration), 'utf8');
    const statements = source.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
    await DB.batch(statements.map((s) => DB.prepare(s)));
  }
  await sql("INSERT INTO products(id, slug, domain, name, from_name, created_at, updated_at) VALUES ('demo','demo','demo.example','Demo','Demo',1,1)").run();
  await sql("INSERT INTO inbox_domains(product_id, enabled_at) VALUES ('demo',1)").run();
  await sql("INSERT INTO mailboxes(product_id, local_part, created_at) VALUES ('demo','help',1)").run();
  for (const session of ['admin', 'other']) {
    await sql("INSERT INTO sessions(id_hash,email,expires_at,created_at) VALUES (?,'admin@example.test',?,1)",
      createHash('sha256').update(session).digest('hex'), Date.now() + 600_000).run();
  }
  const outfile = path.join(temp, 'mailroom.mjs');
  await build({
    entryPoints: ['src/index.ts'], outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker } = await import(pathToFileURL(outfile));
  const sends = [];
  let responseStatus = 200;
  globalThis.fetch = async (request) => {
    assert.equal(request.url, 'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails');
    sends.push(await request.json());
    return Response.json(responseStatus === 200 ? { MessageId: 'ses-' + sends.length } : { message: 'Sensitive provider diagnostic' }, { status: responseStatus });
  };
  const to = 'help+case@demo.example';
  const from = 'person@example.test';
  async function receive(id, parts) {
    const raw = [
      'From: ' + from, 'To: ' + to, 'Subject: Private subject', 'Message-ID: <' + id + '@example.test>',
      'Reply-To: hidden@example.test', 'Bcc: other@example.test', 'X-Secret: sensitive-header', ...parts,
    ].join('\r\n');
    await worker.email({ from, to, raw: new Response(raw).body, setReject: assert.fail }, env);
    return sql('SELECT id FROM inbound_messages WHERE message_id = ?', '<' + id + '@example.test>').first('id');
  }
  const original = await receive('initial', [
    'Content-Type: multipart/mixed; boundary=example', '', '--example', 'Content-Type: text/html; charset=UTF-8', '',
    '<head><style>.secret{color:red}</style></head><body><p>Private <b>details</b> &amp; text</p>',
    '<script>trackingCode()</script><a href="https://tracking.example/private">Link</a><img src="https://tracking.example/pixel"></body>',
    '--example', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="secret.txt"', '', 'private attachment', '--example--',
  ]);
  const second = await receive('another', ['Content-Type: text/plain', '', 'A second body', 'with another line']);
  const request = (id, fields, session = 'admin') => worker.fetch(new Request(origin + '/p/demo/inbox/' + id + (fields ? '/forward' : ''), {
    headers: { origin, cookie: 'mr_session=' + session, accept: 'application/vnd.mailroom.dashboard+json' },
    ...(fields && { method: 'POST', body: new URLSearchParams(fields) }),
  }), env);
  async function page(id = original) {
    const result = await request(id);
    assert.equal(result.status, 200);
    return (await result.json()).html;
  }
  async function token(id) {
    const value = (await page(id)).match(/name="forward_token" value="([^"]+)"/)?.[1];
    assert.ok(value, 'Expected a separate Forward form');
    return value;
  }
  const form = {
    forward_token: await token(), forward_to: 'colleague@example.test', forward_note: 'Private note', confirm_forward: '1',
    from: 'ignored@example.test', subject: 'Ignored', body: 'Ignored',
  };
  async function submit(overrides = {}, id = original, session = 'admin') {
    const result = await request(id, { ...form, ...overrides }, session);
    assert.equal(result.status, 302);
    const redirect = new URL(result.headers.get('location'), origin);
    assert.equal(redirect.pathname, '/p/demo/inbox/' + id);
    assert.doesNotMatch(redirect.href, /private|colleague|sensitive|example.test/i);
    return redirect.searchParams;
  }

  const html = await page();
  assert.match(html, /Attachments and images are omitted/);
  assert.match(html, /name="confirm_forward"/);
  assert.match(html, /name="reply_token"/);
  assert.ok((await submit({ confirm_forward: '' })).has('err'));
  assert.ok((await submit({ forward_token: 'invalid' })).has('err'));
  assert.ok((await submit({}, second)).has('err'));
  assert.ok((await submit({}, original, 'other')).has('err'));
  for (const forward_to of ['', 'a@example.test, b@example.test', 'a@example.test\r\nBcc: b@example.test', 'help+another@demo.example']) {
    assert.ok((await submit({ forward_to })).has('err'));
  }
  assert.equal(sends.length, 0);
  const attempts = await Promise.all([submit(), submit()]);
  assert.equal(attempts.filter((a) => a.has('ok')).length, 1);
  assert.equal(sends.length, 1);
  const mail = sends[0];
  assert.equal(mail.FromEmailAddress, 'help@demo.example');
  assert.deepEqual(mail.Destination, { ToAddresses: ['colleague@example.test'] });
  assert.deepEqual(mail.ReplyToAddresses, ['help@demo.example']);
  assert.equal(mail.Content.Simple.Subject.Data, 'Fwd: Private subject');
  assert.equal(mail.Content.Simple.Body.Html, undefined);
  assert.equal(mail.Content.Simple.Headers, undefined);
  assert.match(mail.Content.Simple.Body.Text.Data, /^Private note\n\n-+ Forwarded message/);
  assert.match(mail.Content.Simple.Body.Text.Data, /> Private details & text/);
  assert.doesNotMatch(JSON.stringify(mail), /ignored|sensitive-header|other@example|hidden@example|tracking|<script|private attachment|secret.txt|\.secret/i);
  for (const product of ['*', 'demo']) {
    await sql("INSERT INTO suppressions VALUES (?,'colleague@example.test','manual',NULL,1)", product).run();
    assert.match((await submit({ forward_token: await token() })).get('err'), /suppression/i);
    await sql('DELETE FROM suppressions WHERE product_id = ?', product).run();
  }
  const stale = await token();
  await sql("UPDATE inbound_messages SET status='spam' WHERE id=?", original).run();
  assert.doesNotMatch(await page(), /name="forward_token"/);
  assert.ok((await submit({ forward_token: stale })).has('err'));
  assert.equal(sends.length, 1);
  responseStatus = 503;
  const failed = { forward_token: await token(second) };
  assert.match((await submit(failed, second)).get('err'), /did not confirm/);
  assert.ok((await submit(failed, second)).has('err'));
  assert.equal(sends.length, 2);
  assert.match(sends[1].Content.Simple.Body.Text.Data, /> A second body\n> with another line/);
  const logs = (await sql("SELECT * FROM messages WHERE template_key='inbox-forward'").all()).results;
  assert.equal(logs.length, 4);
  assert.ok(logs.every((item) => item.subject === null));
  assert.doesNotMatch(JSON.stringify(logs), /private|sensitive|second body/i);
  assert.equal(await sql('SELECT count(*) n FROM inbox_replies').first('n'), 0);
  console.log('Passed manual forward consent, privacy, suppression, isolation, replay and failure checks.');
} finally {
  globalThis.fetch = originalFetch;
  await platform.dispose();
  await rm(temp, { recursive: true, force: true });
}
