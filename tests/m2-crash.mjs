import { readFileSync } from 'node:fs';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { scanIntoIndex } from '../dist/desktop/main/index/store.mjs';

const { path, configs } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const db = openWorkspace(path);
scanIntoIndex(db, configs, { beforeCommit: () => process.exit(86) });
// Must not reach this point (no close, rollback handler, or JS cleanup).
process.exit(1);
