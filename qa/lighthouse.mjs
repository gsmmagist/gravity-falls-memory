import { spawnSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = process.env.QA_OUTPUT || 'artifacts';
const url = process.env.QA_URL || 'http://127.0.0.1:3000';
const cli = fileURLToPath(new URL('../node_modules/lighthouse/cli/index.js', import.meta.url));
await mkdir(output, { recursive: true });

const args = [
  cli, url, '--quiet', '--only-categories=performance,accessibility,best-practices',
  '--output=html', '--output=json', '--output-path=' + join(output, 'lighthouse'),
  '--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage'
];
const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
