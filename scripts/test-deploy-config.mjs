import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { deployConfig } from './deploy-config.mjs';

const example = parseEnv(readFileSync('.env.deploy.example', 'utf8'));
assert.throws(() => deployConfig(example), /CLOUDFLARE_ACCOUNT_ID/);

const input = {
  ...example,
  CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
  D1_DATABASE_ID: '00000000-0000-4000-8000-000000000001',
  WORKER_NAME: 'inbox-demo',
  APP_URL: 'https://inbox-demo.sample.workers.dev/',
  ALLOWED_EMAILS: 'first@example.test, second@example.test',
  LOGIN_FROM: 'Demo <login@example.test>',
  DEV_LOG_MAGIC_LINKS: '1',
  APP_SECRET: 'never-copy',
  AWS_SECRET_ACCESS_KEY: 'never-copy',
  CLOUDFLARE_API_TOKEN: 'never-copy',
};
const config = deployConfig(input);
assert.equal(config.vars.APP_URL, 'https://inbox-demo.sample.workers.dev');
assert.equal(config.vars.ALLOWED_EMAILS, 'first@example.test,second@example.test');
assert.equal(config.vars.INBOX_WORKER, input.WORKER_NAME);
assert.equal(config.vars.INBOX_ACCOUNT_ID, config.account_id);
assert.equal(config.d1_databases[0].database_id, input.D1_DATABASE_ID);
assert.equal(config.d1_databases[0].binding, 'DB');
assert.deepEqual(config.r2_buckets.map((b) => b.bucket_name), [input.BRAND_ASSETS_BUCKET, input.INBOX_BUCKET]);
assert.equal(config.workers_dev, true);
assert.deepEqual(config.routes, []);
assert.doesNotMatch(JSON.stringify(config), /never-copy|DEV_LOG_MAGIC_LINKS|localhost/);
assert.ok(config.secrets.required.includes('APP_SECRET'));
const custom = deployConfig({ ...input, APP_URL: 'https://mail.host.tld' });
assert.equal(custom.workers_dev, false);
assert.deepEqual(custom.routes, [{ pattern: 'mail.host.tld', custom_domain: true }]);

for (const key of Object.keys(example)) {
  assert.throws(() => deployConfig({ ...input, [key]: '' }), new RegExp(key));
}
for (const APP_URL of ['http://localhost:8787', 'https://bad.host/path', 'https://user@host.tld',
  'https://other.demo.workers.dev', example.APP_URL]) {
  assert.throws(() => deployConfig({ ...input, APP_URL }), /APP_URL/);
}
assert.throws(() => deployConfig({ ...input, INBOX_BUCKET: input.BRAND_ASSETS_BUCKET }), /separate/);
assert.throws(() => deployConfig({ ...input, ALLOWED_EMAILS: example.ALLOWED_EMAILS }), /ALLOWED_EMAILS/);
assert.throws(() => deployConfig({ ...input, LOGIN_FROM: example.LOGIN_FROM }), /LOGIN_FROM/);
console.log('Deployment config checks passed.');
