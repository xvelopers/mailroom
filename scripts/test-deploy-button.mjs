import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { buttonConfig, deploy } from './deploy.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'mailroom-button-'));
try {
  const local = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
  const env = {
    CI: 'true', WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', WORKERS_CI_BUILD_UUID: '11111111-2222-4333-8444-555555555555',
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'never-copy', APP_SECRET: 'never-copy',
  };
  const button = ['--cloudflare-button'];
  const source = {
    ...local, name: 'my-worker',
    d1_databases: [{ binding: 'DB', database_name: 'my-db', database_id: '11111111-aaaa-4444-bbbb-222222222222' }],
    r2_buckets: [{ binding: 'BRAND_ASSETS', bucket_name: 'my-assets' }, { binding: 'INBOX', bucket_name: 'my-inbox' }],
    vars: { ...local.vars, APP_URL: 'https://my-worker.sample.workers.dev', ALLOWED_EMAILS: 'admin@sample.tld',
      LOGIN_FROM: 'Mailroom <login@sample.tld>', UNKNOWN: 'never-copy' },
  };
  const config = buttonConfig(source, env);
  assert.equal(config.vars.INBOX_WORKER, source.name);
  assert.equal(config.vars.INBOX_ACCOUNT_ID, env.CLOUDFLARE_ACCOUNT_ID);
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.triggers.crons, ['* * * * *']);
  assert.doesNotMatch(JSON.stringify(config), /never-copy|localhost|-local|DEV_LOG_MAGIC_LINKS|example\.test|routes/);
  const prompts = parseEnv(readFileSync('.dev.vars.example', 'utf8'));
  assert.deepEqual(Object.keys(prompts).sort(), [...config.secrets.required].sort());
  assert.ok(Object.values(prompts).every(value => !value));

  for (const vars of [
    { APP_URL: local.vars.APP_URL }, { APP_URL: 'https://wrong.sample.workers.dev' },
    { APP_URL: 'https://my-worker.sample.workers.dev/path' }, { APP_URL: 'https://user@my-worker.sample.workers.dev' },
    { ALLOWED_EMAILS: 'admin@example.test' }, { LOGIN_FROM: local.vars.LOGIN_FROM }, { LOGIN_FROM: 'a@sample.tld\r\nBcc: extra@sample.tld' },
    { DEV_LOG_MAGIC_LINKS: '1' }, { APP_SECRET: 'never-copy' }, { AWS_REGION: '' }, { SES_CONFIGURATION_SET: '' },
  ]) assert.throws(() => buttonConfig({ ...source, vars: { ...source.vars, ...vars } }, env));
  assert.throws(() => buttonConfig(source, {}), /ACCOUNT_ID/);
  assert.throws(() => buttonConfig(local, env), /Worker name/);
  assert.throws(() => buttonConfig({ ...source, d1_databases: local.d1_databases }, env), /D1/);
  assert.throws(() => buttonConfig({ ...source, r2_buckets: local.r2_buckets }, env), /bucket/);
  assert.throws(() => buttonConfig({ ...source, r2_buckets: source.r2_buckets.map(b => ({ ...b, bucket_name: 'same' })) }, env), /separate/);

  const localCalls = [];
  await deploy(['--dry-run'], {}, cwd, (...args) => localCalls.push(args));
  assert.deepEqual(localCalls, [['scripts/cloudflare.mjs',['deploy','--no-autoconfig','--dry-run'],cwd]]);
  await assert.rejects(deploy(button, {}, cwd, assert.fail), /Workers Build/);
  await assert.rejects(deploy(button, { ...env, WORKERS_CI_BRANCH: 'preview' }, cwd, assert.fail), /Workers Build/);
  await assert.rejects(deploy([], env, cwd, assert.fail), /opt in/);
  await assert.rejects(deploy([...button,'--env','preview'], env, cwd, assert.fail), /opt in/);
  await assert.rejects(deploy(button, env, cwd, assert.fail), /build command/);

  mkdirSync(join(cwd, 'dist/assets'), { recursive: true });
  for (const asset of ['dashboard.js','dashboard.css']) writeFileSync(join(cwd,'dist/assets',asset),'test');
  const generated = join(cwd,'wrangler.deploy.button.json');
  writeFileSync(join(cwd,'wrangler.jsonc'), '// Provisioned by the setup page\n' + JSON.stringify(source));
  const names = config.secrets.required.map(name => ({ name }));
  const calls = [];
  const fakeWrangler = (script, args, dir, capture) => {
    assert.equal(script, 'node_modules/wrangler/bin/wrangler.js');
    assert.equal(dir, cwd);
    assert.deepEqual(args.slice(-2), ['--config', generated]);
    assert.deepEqual(JSON.parse(readFileSync(generated, 'utf8')), config);
    calls.push(args.slice(0, -2).join(' '));
    if (capture) return JSON.stringify(names);
  };
  await deploy(button, env, cwd, fakeWrangler);
  assert.deepEqual(calls, ['secret list --format json', 'deploy --dry-run --no-autoconfig',
    'd1 migrations apply DB --remote', 'deploy --no-autoconfig']);
  assert.ok(!existsSync(generated));
  calls.length = 0;
  names.push({ name: 'DEV_LOG_MAGIC_LINKS' });
  await assert.rejects(deploy(button, env, cwd, fakeWrangler), /development/);
  names.pop();
  names.pop();
  await assert.rejects(deploy(button, env, cwd, fakeWrangler), /required Worker secrets/);
  assert.equal(calls.length, 2);
  assert.ok(!existsSync(generated));

  // Generate only throwaway local secrets, isolated from the working directory.
  mkdirSync(join(cwd,'scripts'));
  for (const script of ['setup-local.mjs','push-keys.mjs']) copyFileSync('scripts/' + script, join(cwd,'scripts',script));
  const setup = () => spawnSync(process.execPath, ['scripts/setup-local.mjs'], { cwd });
  assert.equal(setup().status, 0);
  const localEnv = () => parseEnv(readFileSync(join(cwd,'.dev.vars'),'utf8'));
  const saved = localEnv();
  assert.equal(saved.DEV_LOG_MAGIC_LINKS, '1');
  assert.equal(saved.APP_URL, local.vars.APP_URL);
  assert.equal(saved.ALLOWED_EMAILS, 'admin@example.test');
  assert.ok(saved.APP_SECRET && saved.BETTER_AUTH_SECRET && saved.INBOX_PUSH_KEYS && saved.APP_SECRET !== saved.BETTER_AUTH_SECRET);
  assert.equal(setup().status, 0);
  assert.deepEqual(localEnv(), saved);
  await assert.rejects(deploy(button, env, cwd, assert.fail), /local configuration/);
  console.log('Passed button build gates, binding validation, simulated deployment and local isolation checks.');
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
