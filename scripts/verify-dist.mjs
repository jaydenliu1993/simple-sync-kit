import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const distDir = path.resolve(process.cwd(), 'dist');

const files = fs.readdirSync(distDir);
for (const file of files) {
  const text = fs.readFileSync(path.join(distDir, file), 'utf8');
  const leaked = text.match(/(?:from|require\()\s*['"]@simple-sync-kit\//g);
  if (leaked) {
    console.error(`LEAKED WORKSPACE IMPORT in dist/${file}:`, leaked);
    process.exit(1);
  }
}

const coreCjs = require(path.join(distDir, 'core.cjs'));
const nodeCjs = require(path.join(distDir, 'node.cjs'));
const workerCjs = require(path.join(distDir, 'worker.cjs'));

if (
  typeof coreCjs.SimpleSyncEngine !== 'function' ||
  typeof nodeCjs.LocalDirAdapter !== 'function' ||
  typeof nodeCjs.createNodeStorageAdapter !== 'function' ||
  typeof workerCjs.createWebDavProxyWorker !== 'function'
) {
  console.error('CJS export verification failed');
  process.exit(1);
}

const coreEsm = await import('./../dist/core.mjs');
const nodeEsm = await import('./../dist/node.mjs');
const workerEsm = await import('./../dist/worker.mjs');

if (
  typeof coreEsm.SimpleSyncEngine !== 'function' ||
  typeof nodeEsm.LocalDirAdapter !== 'function' ||
  typeof nodeEsm.createNodeStorageAdapter !== 'function' ||
  typeof workerEsm.createWebDavProxyWorker !== 'function'
) {
  console.error('ESM export verification failed');
  process.exit(1);
}

// Verify SyncError instanceof works across core + node in both CJS and ESM
try {
  nodeCjs.createNodeStorageAdapter({
    id: 't1',
    name: 't1',
    type: 'unknown_type',
    enabled: true,
    include_in_sync_all: true,
    direction: 'bidirectional',
    privacy_mode: 'plain_vault_enc_auth',
    sync_attachments: true,
  });
} catch (err) {
  if (!(err instanceof coreCjs.SyncError)) {
    console.error('CJS instanceof SyncError failed across core/node');
    process.exit(1);
  }
}

try {
  nodeEsm.createNodeStorageAdapter({
    id: 't1',
    name: 't1',
    type: 'unknown_type',
    enabled: true,
    include_in_sync_all: true,
    direction: 'bidirectional',
    privacy_mode: 'plain_vault_enc_auth',
    sync_attachments: true,
  });
} catch (err) {
  if (!(err instanceof coreEsm.SyncError)) {
    console.error('ESM instanceof SyncError failed across core/node');
    process.exit(1);
  }
}

console.log('verify-dist PASS:', {
  files: files.length,
  version: coreEsm.SIMPLE_SYNC_KIT_VERSION,
  cjsOk: true,
  esmOk: true,
  sharedErrorClassOk: true,
});
