import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeDeployConfig } from './deploy-config.mjs';

const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const { path, config } = writeDeployConfig();
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2), '--config', path], {
  env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: config.account_id },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
