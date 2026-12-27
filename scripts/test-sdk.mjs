import assert from 'node:assert/strict';
import { Mailroom, MailroomError } from '../sdk/index.ts';

// Node 24 runs the standalone TS file directly. No real API key or network.
const calls = [];
let result = () => Response.json({ product: { slug: 'demo', name: 'Demo' }, scope: 'test' });
const options = {
  baseUrl: 'https://mail.example.test/', apiKey: 'synthetic-key', product: 'demo',
  fetch: async (url, init) => {
    assert.equal(new URL(url).origin, 'https://mail.example.test');
    assert.equal(init.redirect, 'error');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer synthetic-key');
    assert.equal(headers.get('x-mailroom-product'), 'demo');
    if (init.body) assert.equal(headers.get('content-type'), 'application/json');
    calls.push({ method: init.method, path: new URL(url).pathname, headers, body: init.body && JSON.parse(init.body), signal: init.signal });
    return result();
  },
};
const mail = new Mailroom(options);
const expectCall = (method, path, body, key = null) => {
  const call = calls.at(-1);
  assert.equal(call.method, method);
  assert.equal(call.path, '/v1' + path);
  assert.deepEqual(call.body, body);
  assert.equal(call.headers.get('idempotency-key'), key);
};
assert.doesNotMatch(JSON.stringify(mail), /synthetic-key/);
for (const invalid of [{ apiKey: '' }, { product: '' }, { baseUrl: 'http://example.test' }, { baseUrl: 'https://secret@example.test' }]) {
  assert.throws(() => new Mailroom({ ...options, ...invalid }), TypeError);
}
assert.doesNotThrow(() => new Mailroom({ ...options, baseUrl: 'http://localhost:8787' }));
assert.equal((await mail.whoami()).scope, 'test');
expectCall('GET', '/whoami');
result = () => Response.json({ product: { slug: 'another' }, scope: 'full' });
await assert.rejects(mail.whoami(), { code: 'wrong_project' });
result = () => Response.json({ id: 'm1', test: true });
const direct = { from: 'Demo <login@auth.example.test>', to: 'a@example.test', subject: 'Confirm', text: 'Follow up', reply_to: 'support@example.test' };
const signal = new AbortController().signal;
assert.equal((await mail.sendEmail(direct, { idempotencyKey: 'mail-1', signal })).test, true);
expectCall('POST', '/emails', direct, 'mail-1');
assert.equal(calls.at(-1).signal, signal);
const beforeInvalid = calls.length;
for (const bad of [{ to: ['one@example.test', 'two@example.test'] }, { from: 'news@example.test' }, { subject: 'Hi\r\nBcc: other' }, { text: '' }]) {
  await assert.rejects(mail.sendEmail({ ...direct, ...bad }), TypeError);
}
await assert.rejects(mail.sendEmail(direct, { idempotencyKey: 'bad key' }), TypeError);
assert.throws(() => mail.getContact('..'), TypeError);
assert.equal(calls.length, beforeInvalid);

const auth = { template: 'code', to: direct.to, locale: 'nl', data: { value: 'sample' } };
await mail.sendAuth(auth, { idempotencyKey: 'auth-1' });
expectCall('POST', '/send', auth, 'auth-1');
const event = { event: 'signup', user: { id: 1, email: direct.to }, properties: { plan: 'free' } };
await mail.trackEvent(event, { idempotencyKey: 'event-1' });
expectCall('POST', '/events', event, 'event-1');
await mail.previewTemplate('welcome', { data: { user: event.user } });
expectCall('POST', '/templates/welcome/preview', { data: { user: event.user } });
await mail.getContact('id/a?b');
expectCall('GET', '/contacts/id%2Fa%3Fb');
await mail.upsertContact(1, { email: direct.to });
expectCall('PUT', '/contacts/1', { email: direct.to });
await mail.setPreferences(1, { topics: { news: false } });
expectCall('PATCH', '/contacts/1/preferences', { topics: { news: false } });
await mail.getContactTimeline(direct.to);
expectCall('GET', '/contacts/a%40example.test/timeline');
const flow = { status: 'paused', trigger_event: 'signup', goal_event: 'upgrade', steps: [
  { condition: { source: 'event', field: 'plan', operator: 'equals', value: 'free' },
    then: [{ wait_for: { event: 'upgrade', timeout: '2d' }, else: [{ template: 'tips' }] }] },
] };
await mail.putSequence('trial', flow);
expectCall('PUT', '/sequences/trial', flow);
await mail.getSequence('trial');
expectCall('GET', '/sequences/trial');
await mail.listSequences();
expectCall('GET', '/sequences');

const beforeErrors = calls.length;
result = () => Response.json({ error: { code: 'idempotency_in_progress', message: 'In progress' } },
  { status: 409, headers: { 'Retry-After': '2' } });
await assert.rejects(mail.sendEmail(direct), (e) => e instanceof MailroomError && e.status === 409 &&
  e.code === 'idempotency_in_progress' && e.retryAfter === '2');
result = () => Response.json({ id: 'm3', status: 'failed', reason: 'Rejected' }, { status: 502 });
await assert.rejects(mail.sendAuth(auth), { code: 'send_failed', status: 502, messageId: 'm3' });
result = () => new Response('Bad gateway', { status: 502 });
await assert.rejects(mail.trackEvent(event), { code: 'http_error', status: 502 });
result = () => new Response('<html></html>');
await assert.rejects(mail.whoami(), { code: 'invalid_response' });
result = () => { throw new Error('Connection interrupted'); };
await assert.rejects(mail.sendEmail(direct), /Connection interrupted/);
assert.equal(calls.length, beforeErrors + 5, 'The client must never retry implicitly');
console.log('Passed SDK project checks, auth, mail, events, sequences, contacts, previews and error handling.');
