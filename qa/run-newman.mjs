import { mkdir, readFile, writeFile } from 'node:fs/promises';
import newman from 'newman';

const collection = JSON.parse(await readFile(new URL('./postman-collection.json', import.meta.url), 'utf8'));
const baseUrl = process.env.QA_URL || 'http://127.0.0.1:3000';
const outputDirectory = process.env.QA_OUTPUT || 'artifacts';
await mkdir(outputDirectory, { recursive: true });

newman.run({
  collection,
  envVar: [{ key: 'baseUrl', value: baseUrl }],
  reporters: ['cli'],
  timeoutRequest: 9000
}, async (error, summary) => {
  if (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const { stats, executions, failures } = summary.run;
  const report = {
    timestamp: new Date().toISOString(),
    baseUrl,
    stats: { requests: stats.requests, assertions: stats.assertions },
    operations: executions.map(execution => ({
      name: execution.item.name, status: execution.response?.code,
      milliseconds: execution.response?.responseTime,
      assertions: execution.assertions?.map(assertion => ({ name: assertion.assertion, pass: !assertion.error }))
    })),
    failures: failures.map(failure => ({ item: failure.source?.name, message: failure.error?.message }))
  };
  await writeFile(outputDirectory + '/newman.json', JSON.stringify(report, null, 2) + '\n');
  if (failures.length) process.exitCode = 1;
});
