import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

// Real local D1/R2 and the dashboard routes. No network sends or real AWS credentials.
const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-reply-test-'));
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
  for (const id of ['one', 'two']) {
    await sql('INSERT INTO products(id, slug, domain, name, from_name, created_at, updated_at) VALUES (?,?,?,?,?,1,1)',
      id, id, id + '.example', id, id).run();
    await sql('INSERT INTO inbox_domains(product_id, enabled_at) VALUES (?,1)', id).run();
    await sql("INSERT INTO mailboxes(product_id, local_part, created_at) VALUES (?,'help',1)", id).run();
    await sql('INSERT INTO sessions(id_hash,email,expires_at,created_at,product_id) VALUES (?,?,?,?,?)',
      createHash('sha256').update(id).digest('hex'), 'admin@example.test', Date.now() + 600_000, Date.now(), id === 'one' ? null : id).run();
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
    return Response.json(responseStatus === 200 ? { MessageId: 'ses-' + sends.length } : { message: 'private error' }, { status: responseStatus });
  };

  async function receive(product, id, headers, subject = 'Help needed') {
    const to = 'help+case@' + product + '.example';
    const from = 'person@example.test';
    const raw = ['From: ' + from, 'To: ' + to, 'Subject: ' + subject, 'Message-ID: <' + id + '@example.test>', ...headers, '', 'Can you help?'].join('\r\n');
    await worker.email({ from, to, raw: new Response(raw).body, setReject: assert.fail }, env);
    return sql('SELECT * FROM inbound_messages WHERE product_id = ? AND message_id = ?', product, '<' + id + '@example.test>').first();
  }
  const incoming = await receive('one', 'question', ['Reply-To: support@example.test', 'References: <prior@example.test>']);
  const url = '/p/one/inbox/' + incoming.id;
  const request = (path, fields, session = 'one', headers = {}) => worker.fetch(new Request(origin + path, {
    headers: { origin, cookie: 'mr_session=' + session, accept: 'application/vnd.mailroom.dashboard+json', ...headers },
    ...(fields && { method: 'POST', body: new URLSearchParams(fields) }),
  }), env);
  async function page(path = url) {
    const result = await request(path);
    assert.equal(result.status, 200);
    return (await result.json()).html;
  }
  async function token(path) {
    const value = (await page(path)).match(/name="reply_token" value="([^"]+)"/)?.[1];
    assert.ok(value, 'Expected a reply form');
    return value;
  }
  async function submit(reply_token, body = 'Answer <em>text</em>', path = url) {
    const result = await request(path + '/reply', { reply_token, body, to: 'ignored@example.test', from: 'ignored@example.test', subject: 'ignored' });
    assert.equal(result.status, 302);
    const redirect = new URL(result.headers.get('location'), origin);
    assert.equal(redirect.pathname, path);
    assert.ok(!redirect.href.includes('private') && !redirect.href.includes('Answer'));
    return redirect.searchParams;
  }

  const inbox = '/p/one/inbox';
  const filters = '?mailbox=help&q=needed&unread=1';
  const list = await page(inbox + filters);
  assert.ok(list.includes(`data-message-id="${incoming.id}"`));
  assert.ok(list.includes(url + filters.replaceAll('&', '&amp;')));
  assert.doesNotMatch(list, /name="reply_token"|name="forward_token"/);
  assert.equal(await sql('SELECT read_at FROM inbound_messages WHERE id=?', incoming.id).first('read_at'), null);
  assert.doesNotMatch(await page(inbox + '?mailbox=other'), /data-message-id=/);
  assert.doesNotMatch(await page(inbox + '?q=unrelated'), /data-message-id=/);
  const loadMail = async (path, version = 'full') => {
    const response = await request(path, undefined, 'one', { 'X-Mailroom-List': version });
    assert.equal(response.status, 200);
    return response.json();
  };
  const initial = await loadMail(inbox);
  assert.equal(initial.html, '');
  assert.equal(initial.mail.view.counts.inbox.unread, 1);
  assert.deepEqual(initial.mail.view.rows.map(row => row.id), [incoming.id]);
  assert.deepEqual(Object.keys(initial.mail.view.rows[0]).sort(),
    ['attachmentCount', 'from_email', 'from_name', 'id', 'read_at', 'received_at', 'snippet', 'subject']);
  const version = 'inbox:' + initial.mail.stamp;
  const read = await loadMail(url, version);
  assert.equal(read.reader.selected, incoming.id);
  assert.equal(read.reader.counts.inbox.unread, 0);
  assert.ok(!read.mail && !read.shell, 'Reader response must not recreate the workspace');
  assert.doesNotMatch(read.html, /data-message-list|mail-folders/);
  assert.match(read.html, /name="reply_token"/);
  assert.equal((await loadMail(url, 'inbox:' + read.reader.stamp)).reader.selected, incoming.id);
  assert.ok((await loadMail(url, version)).mail, 'Stale list should receive updated rows');
  assert.ok((await loadMail(url, 'archived:' + read.reader.stamp)).mail, 'Folder must match');
  assert.ok((await loadMail(url + filters, 'inbox:' + read.reader.stamp)).mail, 'Unread list needs fresh rows');
  assert.equal((await request(url, undefined, 'two', { 'X-Mailroom-List': version })).status, 403);
  const opened = await page(url + filters);
  assert.ok(opened.includes(`data-reading="${incoming.id}"`));
  assert.ok(opened.includes(`data-message-id="${incoming.id}"`), 'The opened message stays selected in Unread');
  assert.ok(await sql('SELECT read_at FROM inbound_messages WHERE id=?', incoming.id).first('read_at'));
  assert.doesNotMatch(await page(inbox + filters), /data-message-id=/);
  assert.equal((await request(url, undefined, 'two')).status, 403);
  assert.equal((await request('/p/two/inbox/' + incoming.id)).status, 404);
  const first = await token();
  env.AWS_ACCESS_KEY_ID = '';
  assert.match(await page(), /Configure Amazon SES credentials/);
  assert.doesNotMatch(await page(), /name="reply_token"/);
  assert.ok((await submit(first)).has('err'));
  env.AWS_ACCESS_KEY_ID = 'test';
  assert.equal((await request(url + '/reply', { reply_token: first, body: 'No' }, 'two')).status, 403);
  assert.equal((await request('/p/two/inbox/' + incoming.id + '/reply', { reply_token: first, body: 'No' })).status, 404);
  for (const bad of ['', ' ', 'x'.repeat(20001), 'test\x00']) assert.ok((await submit(first, bad)).has('err'));
  assert.ok((await submit('invalid')).has('err'));
  assert.equal(sends.length, 0);
  const attempts = await Promise.all([submit(first), submit(first)]);
  assert.equal(attempts.filter((a) => a.has('ok')).length, 1);
  assert.equal(sends.length, 1);
  const mail = sends[0];
  assert.equal(mail.FromEmailAddress, 'help@one.example');
  assert.deepEqual(mail.ReplyToAddresses, ['help@one.example']);
  assert.deepEqual(mail.Destination.ToAddresses, ['support@example.test']);
  assert.equal(mail.Content.Simple.Subject.Data, 'Re: Help needed');
  assert.equal(mail.Content.Simple.Body.Text.Data, 'Answer <em>text</em>');
  assert.deepEqual(mail.Content.Simple.Headers, [
    { Name: 'In-Reply-To', Value: '<question@example.test>' },
    { Name: 'References', Value: '<prior@example.test> <question@example.test>' },
  ]);
  assert.equal(mail.ConfigurationSetName, 'test');
  const followup = await receive('one', 'followup', ['In-Reply-To: <ses-1@us-east-1.amazonses.com>'], 'Re: Help needed');
  assert.equal(followup.thread_id, incoming.id);
  const followupPath = '/p/one/inbox/' + followup.id;
  assert.match(await page(followupPath), /Answer &lt;em&gt;text&lt;\/em&gt;/);
  assert.ok((await submit(first, 'Replay', followupPath)).has('err'));
  const other = await receive('two', 'other', ['In-Reply-To: <ses-1@us-east-1.amazonses.com>']);
  assert.equal(other.id, other.thread_id);
  assert.ok(!(await page(url)).includes(other.id));
  assert.doesNotMatch(await page('/p/two/inbox/' + other.id), /Answer/);

  for (const [product, reason] of [['*', 'bounce'], ['one', 'manual'], ['one', 'complaint']]) {
    await sql("INSERT INTO suppressions VALUES (?,'support@example.test',?,NULL,1)", product, reason).run();
    assert.match((await submit(await token())).get('err'), /suppression/);
    await sql('DELETE FROM suppressions WHERE product_id = ?', product).run();
  }
  const multiple = await receive('one', 'multiple', ['Reply-To: a@example.test, b@example.test']);
  assert.doesNotMatch(await page('/p/one/inbox/' + multiple.id), /name="reply_token"/);
  await sql("UPDATE inbound_messages SET subject=? WHERE id=?", 'Unsafe\r\nBcc: extra@example.test', followup.id).run();
  assert.doesNotMatch(await page(followupPath), /name="reply_token"/);
  await sql("UPDATE inbound_messages SET subject='Re: Help needed' WHERE id=?", followup.id).run();
  await sql("UPDATE inbound_messages SET status='spam' WHERE id=?", followup.id).run();
  assert.doesNotMatch(await page(followupPath), /name="reply_token"/);
  await sql("UPDATE inbound_messages SET status='inbox' WHERE id=?", followup.id).run();
  assert.equal(sends.length, 1);
  for (const status of [400, 503]) {
    responseStatus = status;
    const form = await token(followupPath);
    const result = await submit(form, 'Reply ' + status, followupPath);
    assert.match(result.get('err'), status === 400 ? /rejected/ : /did not confirm/);
    assert.ok((await submit(form, 'Reply ' + status, followupPath)).has('err'));
  }
  assert.equal(sends.length, 3, 'Neither HTTP retries nor form replays should duplicate the send');
  assert.equal(sends[1].Content.Simple.Subject.Data, 'Re: Help needed');
  assert.deepEqual(sends[1].Destination.ToAddresses, ['person@example.test']);
  assert.equal(await sql("SELECT count(*) n FROM messages WHERE stream='reply' AND status='sent' AND ses_message_id='ses-1'").first('n'), 1);
  assert.equal(await sql("SELECT count(*) n FROM messages WHERE stream='reply' AND status='failed'").first('n'), 1);
  assert.equal(await sql("SELECT count(*) n FROM messages WHERE stream='reply' AND status='suppressed'").first('n'), 3);
  const stale = await token();
  await sql("DELETE FROM mailboxes WHERE product_id='one'").run();
  assert.ok((await submit(stale)).has('err'));
  assert.equal(sends.length, 3);
  await sql("DELETE FROM products WHERE id='one'").run();
  assert.equal(await sql('SELECT count(*) n FROM inbox_replies').first('n'), 0);
  console.log('Passed inbox reply, SES threading, isolation, duplicate submission, failure and suppression checks.');
} finally {
  globalThis.fetch = originalFetch;
  await platform.dispose();
  await rm(temp, { recursive: true, force: true });
}
