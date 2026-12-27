import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const base = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const envFile = new URL('../.env.deploy', import.meta.url);
const output = fileURLToPath(new URL('../wrangler.deploy.json', import.meta.url));

export function deployConfig(env) {
  function required(key, pattern) {
    const value = env[key]?.trim();
    if (!value || (pattern && !pattern.test(value))) {
      throw new Error('Set a valid ' + key + ' in .env.deploy or the deployment environment. See .env.deploy.example.');
    }
    return value;
  }

  const account = required('CLOUDFLARE_ACCOUNT_ID', /^[a-f0-9]{32}$/i);
  const name = required('WORKER_NAME', /^[a-z0-9][a-z0-9-]*$/);
  const database = required('D1_DATABASE_NAME');
  const id = required('D1_DATABASE_ID', /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
  const assets = required('BRAND_ASSETS_BUCKET');
  const inbox = required('INBOX_BUCKET');
  if (assets === inbox) throw new Error('Use separate BRAND_ASSETS_BUCKET and INBOX_BUCKET buckets.');

  const url = URL.parse(required('APP_URL'));
  if (!url || url.protocol !== 'https:' || url.href !== url.origin + '/' || url.port ||
      /(^|\.)(localhost|example\.(com|org|net)|test|invalid|example)$/.test(url.hostname)) {
    throw new Error('APP_URL must be the HTTPS origin of your deployment, without a path.');
  }
  const workersDev = url.hostname.endsWith('.workers.dev');
  if (workersDev && !url.hostname.startsWith(name + '.')) {
    throw new Error('APP_URL must match WORKER_NAME on workers.dev.');
  }
  const admins = required('ALLOWED_EMAILS').split(',').map((email) => email.trim());
  if (admins.some((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email === 'admin@example.com')) {
    throw new Error('ALLOWED_EMAILS must list real dashboard administrators, separated by commas.');
  }
  const sender = required('LOGIN_FROM', /^[^\r\n]*@[^@\s<>]+>?$/);
  if (sender.includes('@auth.example.com')) throw new Error('Set LOGIN_FROM to your verified SES sender.');

  // Only these settings become plaintext bindings. Never spread process.env or .dev.vars into vars.
  return {
    ...base,
    name,
    account_id: account,
    workers_dev: workersDev,
    routes: workersDev ? [] : [{ pattern: url.hostname, custom_domain: true }],
    r2_buckets: [
      { binding: 'BRAND_ASSETS', bucket_name: assets },
      { binding: 'INBOX', bucket_name: inbox },
    ],
    d1_databases: [{ binding: 'DB', database_name: database, database_id: id, migrations_dir: 'migrations' }],
    triggers: { crons: ['* * * * *'] },
    observability: { enabled: true },
    ...(env.ENABLE_WORKERS_AI === '1' && { ai: { binding: 'AI' } }),
    secrets: { required: ['APP_SECRET', 'BETTER_AUTH_SECRET', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] },
    vars: {
      APP_URL: url.origin,
      AWS_REGION: required('AWS_REGION'),
      ALLOWED_EMAILS: admins.join(','),
      LOGIN_FROM: sender,
      SES_CONFIGURATION_SET: required('SES_CONFIGURATION_SET'),
      INBOX_WORKER: name,
      INBOX_ACCOUNT_ID: account,
      ...(env.MCP_REGISTRY_PUBLIC_KEY && { MCP_REGISTRY_PUBLIC_KEY: required('MCP_REGISTRY_PUBLIC_KEY', /^[A-Za-z0-9+/]{43}=$/) }),
    },
  };
}

export function writeDeployConfig() {
  const local = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  const config = deployConfig({ ...local, ...process.env });
  writeFileSync(output, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  return { path: output, config };
}
