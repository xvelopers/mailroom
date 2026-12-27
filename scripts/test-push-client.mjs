import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';

// All browser APIs and the push service are simulated. No network or OS notifications.
const script = await readFile(new URL('../src/dashboard/inbox-push.ts', import.meta.url), 'utf8');
const { code } = await transform(script, { loader: 'ts', format: 'cjs' });
const key = Buffer.alloc(65, 4);
const endpoint = 'https://push.example.test/device';
const calls = [];
const projects = new Set();
let current = null;
let prompts = 0;
let subscriptions = 0;
let redirected = false;
let closeDuringPermission;
const Notification = {
  permission: 'default',
  async requestPermission() {
    prompts++;
    closeDuringPermission?.();
    return this.permission = 'granted';
  },
};
const worker = Object.assign(new EventTarget(), { state: 'installing' });
const registration = {
  installing: worker,
  pushManager: {
    async getSubscription() { return current; },
    async subscribe(options) {
      subscriptions++;
      assert.equal(options.userVisibleOnly, true);
      assert.deepEqual(Buffer.from(options.applicationServerKey), key);
      current = {
        endpoint,
        toJSON: () => ({ endpoint, keys: { auth: 'test', p256dh: 'test' } }),
        unsubscribe() { assert.fail('Other projects share this subscription'); },
      };
      return current;
    },
  },
};
const module = { exports: {} };
runInNewContext(code, {
  module, AbortController, atob, Notification,
  window: { isSecureContext: true, Notification, PushManager: class {}, setTimeout, clearTimeout },
  navigator: { serviceWorker: {
    get ready() { assert.fail('The inbox is outside the worker scope'); },
    async register(url) { assert.equal(url, '/assets/inbox-sw.js'); return registration; },
  } },
  async fetch(url, options) {
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'same-origin');
    const body = JSON.parse(options.body);
    calls.push(body.action);
    assert.equal(body.subscription?.endpoint ?? body.endpoint, endpoint);
    if (redirected) return { ok: true, redirected: true, json: () => ({ enabled: true }) };
    if (body.action === 'enable') projects.add(url);
    if (body.action === 'disable') projects.delete(url);
    return { ok: true, json: () => ({ enabled: projects.has(url) }) };
  },
});
function mount(slug) {
  const label = {};
  const status = {};
  const button = Object.assign(new EventTarget(), {
    setAttribute() {}, toggleAttribute() {}, querySelector: () => label,
  });
  const panel = {
    dataset: { url: '/p/' + slug + '/inbox/push', key: key.toString('base64url') },
    querySelector: (selector) => selector === '[data-push-toggle]' ? button : status,
  };
  const dispose = module.exports.mountInboxPush({ querySelector: () => panel });
  const click = async () => { button.dispatchEvent(new Event('click')); await setImmediate(); };
  return { button, label, status, click, dispose };
}
const first = mount('one');
await setImmediate();
assert.equal(first.button.disabled, true);
worker.state = 'activated';
worker.dispatchEvent(new Event('statechange'));
await setImmediate();
assert.equal(first.label.textContent, 'Turn on');
assert.equal(prompts, 0);
await first.click();
assert.equal(prompts, 1);
assert.equal(first.label.textContent, 'Turn off');
first.dispose();
await first.click();
assert.deepEqual(calls, ['enable']);
const second = mount('two');
await setImmediate();
assert.equal(second.label.textContent, 'Turn on');
await second.click();
await second.click();
assert.deepEqual(calls, ['enable', 'status', 'enable', 'disable']);
assert.deepEqual([...projects], ['/p/one/inbox/push']);
assert.equal(subscriptions, 1);
assert.equal(prompts, 1);
second.dispose();

redirected = true;
const again = mount('one');
await setImmediate();
assert.equal(again.label.textContent, 'Retry');
assert.ok(!again.status.textContent.includes(endpoint));
redirected = false;
await again.click();
assert.equal(again.label.textContent, 'Turn off');
again.dispose();
Notification.permission = 'denied';
const denied = mount('one');
assert.equal(denied.button.disabled, true);
assert.equal(denied.label.textContent, 'Blocked');
denied.dispose();
Notification.permission = 'default';
current = null;
const gone = mount('three');
closeDuringPermission = gone.dispose;
await setImmediate();
await gone.click();
assert.equal(subscriptions, 1);

const listeners = {};
const notifications = [];
const opened = [];
const existing = [];
const origin = 'https://mailroom.example';
const sw = await readFile(new URL('../public/assets/inbox-sw.js', import.meta.url), 'utf8');
runInNewContext(sw, { URL, self: {
  location: { origin },
  addEventListener(name, callback) { listeners[name] = callback; },
  registration: { async showNotification(title, options) { notifications.push({ title, ...options }); } },
  clients: { matchAll: async () => existing, openWindow: async (url) => opened.push(url) },
} });
async function dispatch(name, event) {
  let task;
  listeners[name]({ ...event, waitUntil(promise) { task = promise; } });
  assert.ok(task);
  await task;
}
const path = '/p/one/inbox/inm_abc';
await dispatch('push', { data: { json: () => ({ path, subject: 'private' }) } });
const notice = notifications.at(-1);
assert.doesNotMatch(notice.title + notice.body, /private|inm_abc/);
assert.equal(notice.data.path, path);
const click = (data) => dispatch('notificationclick', { notification: { data, close() {} } });
await click(notice.data);
assert.equal(opened.at(-1), origin + path);
let focused = false;
existing.push({ url: origin + path, focus: async () => { focused = true; } });
await click(notice.data);
assert.ok(focused);
assert.equal(opened.length, 1);
for (const unsafe of ['//bad.example', 'https://bad.example/', '/p/../inbox/abc', '/p/x/inbox/../logout', '/logout', path + '?token=secret']) {
  await dispatch('push', { data: { json: () => ({ path: unsafe }) } });
  assert.equal(notifications.at(-1).data.path, '/');
  await click({ path: unsafe });
  assert.equal(opened.at(-1), origin + '/');
}
await dispatch('push', { data: { json() { throw new Error('Malformed'); } } });
assert.equal(notifications.at(-1).data.path, '/');
console.log('Passed simulated Web Push permission, registration, project isolation, navigation, and notification URL checks.');
