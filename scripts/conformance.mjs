#!/usr/bin/env node
// Differential conformance run.
//   node scripts/conformance.mjs                       # diff against recorded goldens
//   REDIS_URL=redis://127.0.0.1:6399 node scripts/conformance.mjs   # live diff

import fs from 'node:fs';
import path from 'node:path';
import { createServer } from '../src/server.js';
import { runConformance, parseRedisUrl, ROOT } from '../src/conformance.js';

const args = process.argv.slice(2);
const flag = args.indexOf('--redis');
const url = flag >= 0 ? args[flag + 1] : process.env.REDIS_URL;
const redis = url ? parseRedisUrl(url) : null;

const ours = await createServer().listen(0);
let report;
try {
  report = await runConformance({ port: ours.port, redis });
} finally {
  await ours.close();
}

const outFile = path.join(ROOT, 'conformance', 'report.json');
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

console.log(`redis-wire ${report.totals.passed}/${report.totals.sessions} sessions, ${report.totals.steps} steps compared vs ${report.target}`);
for (const r of report.results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'} ${r.name.padEnd(16)} ${r.steps} steps${r.pass ? '' : ` (${r.failureCount} mismatches)`}`);
  for (const f of r.failures) {
    console.log(`      step ${f.step} ${JSON.stringify(f.command)}`);
    console.log(`        expected ${JSON.stringify(f.expected)}`);
    console.log(`        actual   ${JSON.stringify(f.actual)}${f.why ? `  [${f.why}]` : ''}`);
  }
}
process.exit(report.totals.failed === 0 ? 0 : 1);
