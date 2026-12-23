import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const baseUrl = process.env.QA_URL || 'http://127.0.0.1:3000';
const output = process.env.QA_OUTPUT || 'artifacts';
const registration = await fetch(baseUrl + '/api/auth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ login: 'perf_' + randomBytes(4).toString('hex'), password: 'Local performance 42' })
});
assert.equal(registration.status, 201);
const { accessToken } = await registration.json();
const headers = { Authorization: 'Bearer ' + accessToken };
const repetitions = 20;

async function measure(path, method, expected) {
  const start = performance.now();
  const response = await fetch(baseUrl + path, { method, headers });
  assert.equal(response.status, expected);
  await response.arrayBuffer();
  return performance.now() - start;
}

const observations = [];
for (const route of [
  { method: 'GET', path: '/api/health', status: 200 },
  { method: 'GET', path: '/api/progress', status: 200 },
  { method: 'POST', path: '/api/games', status: 201 },
  { method: 'GET', path: '/api/leaderboard', status: 200 }
]) {
  const single = await measure(route.path, route.method, route.status);
  const samples = [];
  for (let index = 0; index < repetitions; index++) samples.push(await measure(route.path, route.method, route.status));
  const round = value => Number(value.toFixed(2));
  observations.push({
    ...route, singleMs: round(single), meanMs: round(samples.reduce((sum, value) => sum + value, 0) / samples.length),
    minMs: round(Math.min(...samples)), maxMs: round(Math.max(...samples)), samplesMs: samples.map(round)
  });
}
await mkdir(output, { recursive: true });
await writeFile(join(output, 'performance.json'), JSON.stringify({
  timestamp: new Date().toISOString(), repetitions, baseUrl, observations
}, null, 2) + '\n');
console.table(observations.map(({ samplesMs, ...stat }) => ({ ...stat, samples: samplesMs.length })));
