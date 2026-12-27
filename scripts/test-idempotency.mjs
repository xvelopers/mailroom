import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

// Use the real API, disposable local D1 and a stubbed SES endpoint. No email leaves the test.
const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const dir = await mkdtemp(path.join(tmpdir(), 'mailroom-idempotency-'));
const originalFetch = globalThis.fetch;
try {
  const { DB } = platform.env;
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  for (const migration of (await readdir('migrations')).sort()) {
    const source = await readFile(path.join('migrations', migration), 'utf8');
    const statements = source.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
    await DB.batch(statements.map((s) => DB.prepare(s)));
  }
  const outfile = path.join(dir, 'api.mjs');
  await build({
    stdin: { contents: `
      export { api } from './src/routes/api';
      export { processDue } from './src/services/sequences';
      export { cleanupIdempotency } from './src/services/idempotency';
    `, resolveDir: process.cwd() },
    outfile, bundle: true, platform: 'node', format: 'esm',
  });
  const { api, processDue, cleanupIdempotency } = await import(pathToFileURL(outfile));
  const env = {
    DB, APP_SECRET: 'test-secret', APP_URL: 'https://mailroom.example', ADMIN_API_KEY: 'test-admin',
    AWS_ACCESS_KEY_ID: 'test-access', AWS_SECRET_ACCESS_KEY: 'test-secret', AWS_REGION: 'us-east-1',
  };
  for (const id of ['one', 'two']) {
    await sql('INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES (?,?,?,?,?,1,1)',
      id, id, id, id + '.example', id).run();
    await sql('INSERT INTO api_keys(id,product_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,1)',
      id, id, id, id, createHash('sha256').update(id).digest('hex')).run();
  }
  async function request(route, body, key, token = 'one', method = 'POST') {
    const work = [];
    const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'X-Mailroom-Product': 'one' };
    if (key !== undefined) headers['Idempotency-Key'] = key;
    const res = await api.fetch(new Request(env.APP_URL + route, {
      method, headers, body: JSON.stringify(body),
    }), env, { waitUntil: (task) => work.push(task) });
    await Promise.all(work);
    return { status: res.status, data: await res.json(), replay: res.headers.get('Idempotency-Replayed'), retry: res.headers.get('Retry-After') };
  }
  const put = async (route, body, token) => {
    const res = await request(route, body, undefined, token, 'PUT');
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };
  for (const token of ['one', 'two']) {
    await put('/templates/login', { stream: 'auth', variants: [{ subject: 'Code {{ code }}', text: 'Code {{ code }}' }] }, token);
  }
  const outgoing = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let reject = false;
  globalThis.fetch = async (req) => {
    assert.equal(new URL(req.url).hostname, 'email.us-east-1.amazonaws.com');
    outgoing.push(await req.json());
    started.resolve();
    await release.promise;
    if (reject) return Response.json({ message: 'Rejected' }, { status: 400 });
    return Response.json({ MessageId: 'ses-' + outgoing.length });
  };

  const key = 'operation-99-private';
  const auth = { template: 'login', to: 'user@example.test', data: { code: '864213', items: [1, 2] } };
  const send = (payload = auth, k = key, token) => request('/send', payload, k, token);
  for (const invalid of ['', 'bad key', 'two,keys', 'x'.repeat(256)]) {
    const result = await send(auth, invalid);
    assert.equal(result.status, 400);
    assert.equal(result.data.error.code, 'invalid_idempotency_key');
  }
  const first = send();
  await Promise.race([started.promise, first.then((res) => assert.fail(JSON.stringify(res)))]);
  const concurrent = await send();
  assert.equal(concurrent.status, 409);
  assert.equal(concurrent.data.error.code, 'idempotency_in_progress');
  assert.equal(concurrent.retry, '2');
  assert.equal((await send({ ...auth, to: 'different@example.test' })).data.error.code, 'idempotency_conflict');
  release.resolve();
  const sent = await first;
  assert.equal(sent.status, 200);
  assert.equal(sent.replay, null);
  assert.equal(outgoing[0].Content.Simple.Subject.Data, 'Code 864213');
  assert.equal(await sql('SELECT subject FROM messages WHERE id=?', sent.data.id).first('subject'), null);
  const replay = await send({ data: { items: [1, 2], code: '864213' }, to: auth.to, template: 'login' }, key, env.ADMIN_API_KEY);
  assert.deepEqual(replay, { ...sent, replay: 'true' });
  assert.equal((await send({ ...auth, data: { ...auth.data, items: [2, 1] } })).data.error.code, 'idempotency_conflict');
  assert.equal((await send(auth, key, 'wrong-key')).status, 401);
  assert.equal(outgoing.length, 1);
  assert.notEqual((await send(auth, key, 'two')).data.id, sent.data.id);
  assert.equal(outgoing.length, 2);
  const receipts = (await sql('SELECT * FROM idempotency_keys').all()).results;
  assert.equal(receipts.length, 2);
  assert.doesNotMatch(JSON.stringify(receipts), /864213|operation-99-private|user@example|test-secret/);
  assert.ok(receipts[0].expires_at > Date.now() + 23 * 60 * 60_000);

  // Header omission keeps the original unkeyed behavior. A failed send is still a recorded outcome.
  await request('/send', auth);
  await request('/send', auth);
  assert.equal(outgoing.length, 4);
  reject = true;
  const failed = await send(auth, 'failed');
  assert.equal(failed.status, 502);
  assert.deepEqual(await send(auth, 'failed'), { ...failed, replay: 'true' });
  assert.equal(outgoing.length, 5);
  reject = false;
  const invalid = await send({}, 'invalid');
  assert.equal(invalid.status, 400);
  assert.deepEqual(await send({}, 'invalid'), { ...invalid, replay: 'true' });

  // Same project and key, different endpoint. Each distinct event starts its own run.
  await put('/event-types/signup', {});
  await put('/templates/welcome', { stream: 'updates', variants: [{ subject: 'Welcome', text: 'Hello' }] });
  await put('/sequences/onboard', { trigger_event: 'signup', entry: 'every_time', steps: [{ template: 'welcome', delay: '1d' }] });
  const event = { event: 'signup', user: { id: 'alice', email: auth.to }, properties: { plan: 'starter' } };
  const tracked = await request('/events', event, key);
  assert.equal(tracked.status, 200);
  assert.equal(tracked.data.sequences[0].enrolled, true);
  assert.deepEqual(await request('/events', event, key), { ...tracked, replay: 'true' });
  assert.equal((await request('/events', { ...event, properties: {} }, key)).status, 409);
  assert.equal(await sql('SELECT received_count FROM event_types').first('received_count'), 1);
  assert.equal(await sql('SELECT count(*) AS n FROM events').first('n'), 1);
  assert.equal(await sql('SELECT count(*) AS n FROM enrollments').first('n'), 1);

  // Simulate interruption, expiry before cleanup, and deletion of a separate project.
  await sql("UPDATE idempotency_keys SET response_enc=NULL, status=NULL, expires_at=? WHERE operation='events'", Date.now() + 60_000).run();
  assert.equal((await request('/events', event, key)).data.error.code, 'idempotency_unknown');
  await sql("UPDATE idempotency_keys SET expires_at=1 WHERE operation='events'").run();
  const fresh = await request('/events', event, key);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.replay, null);
  assert.notEqual(fresh.data.sequences[0].enrollment_id, tracked.data.sequences[0].enrollment_id);
  await sql("DELETE FROM products WHERE id='two'").run();
  assert.equal(await sql("SELECT count(*) AS n FROM idempotency_keys WHERE product_id='two'").first('n'), 0);
  await sql("UPDATE idempotency_keys SET expires_at=1 WHERE operation='events'").run();
  await cleanupIdempotency(env);
  assert.equal(await sql("SELECT count(*) AS n FROM idempotency_keys WHERE operation='events'").first('n'), 0);
  assert.deepEqual(await send(), { ...sent, replay: 'true' });

  // Four returned SES failures plus a thrown template error must stop on the fifth attempt.
  const enrollment = tracked.data.sequences[0].enrollment_id;
  reject = true;
  for (let n = 1; n <= 5; n++) {
    await sql('UPDATE enrollments SET next_run_at=1 WHERE id=?', enrollment).run();
    const error = console.error;
    if (n === 5) {
      await sql("UPDATE sequence_steps SET template_key='missing'").run();
      console.error = (message, id, issue) => {
        assert.equal(message, 'sequence step failed');
        assert.equal(id, enrollment);
        assert.equal(issue.code, 'template_not_found');
      };
    }
    const before = Date.now();
    try {
      assert.deepEqual(await processDue(env), { due: 1, sent: 0 });
    } finally {
      console.error = error;
    }
    const row = await sql('SELECT * FROM enrollments WHERE id=?', enrollment).first();
    assert.equal(row.attempts, n);
    if (n < 5) {
      assert.equal(row.status, 'active');
      assert.ok(row.next_run_at >= before + 15 * 60_000);
    } else {
      assert.equal(row.status, 'exited');
      assert.match(row.exit_reason, /failed: .*missing/);
      assert.equal(row.next_run_at, null);
      assert.equal(row.data, '{}');
    }
  }
  assert.deepEqual(await processDue(env), { due: 0, sent: 0 });
  console.log('Passed request deduplication, concurrent sends, scope, redaction, expiry and retry limits.');
} finally {
  globalThis.fetch = originalFetch;
  await platform.dispose();
  await rm(dir, { recursive: true, force: true });
}
