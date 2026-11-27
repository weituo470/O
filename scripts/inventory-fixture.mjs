import { inventory } from '../dist/desktop/main/sources/inventory.mjs';
import { createFixture } from '../tests/fixtures/m1.mjs';

const args = process.argv.slice(2).filter((arg) => arg !== '--');
if (args.length > 1 || (args.length === 1 && args[0] !== '--json')) {
  console.error('Usage: inventory:fixture [--json] (generates synthetic roots; no external paths)');
  process.exit(2);
}

const data = inventory(createFixture().configs);
if (args[0] === '--json') {
  console.log(JSON.stringify(data, null, 2));
} else {
  console.log(`Synthetic inventory: ${data.uniqueSessions} unique sessions`);
  for (const r of data.reports) {
    console.log(`${r.provider}: ${r.uniqueSessions} sessions, ${r.files.discovered} files ` +
      `(${r.files.parsed} parsed, ${r.files.skipped} skipped, ${r.files.failed} failed), ${r.status}`);
    if (r.issues.length) console.log('  ' + r.issues.map(({ code, count }) => `${code}=${count}`).join(', '));
  }
}
