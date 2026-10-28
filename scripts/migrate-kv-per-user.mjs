#!/usr/bin/env node
// =============================================================================
// One-time KV migration: single-array user store → per-record keys
// =============================================================================
// Copies the legacy `ctf:users` array and `ctf:passwords` map into the
// per-record layout read by src/lib/auth-service.ts, then writes
// `ctf:schema-version` so the app stops consulting the legacy keys.
//
// Safe to run while the new code is live: keys that already exist (records
// the app has written since deploy) are never overwritten. The legacy keys
// are left in place as a backup.
//
// Usage:
//   node scripts/migrate-kv-per-user.mjs --namespace-id <id> [--dry-run]
//
// Requires an authenticated wrangler (`npx wrangler login`, or
// CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID in the environment).
// =============================================================================

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const nsIndex = args.indexOf('--namespace-id');
const namespaceId = nsIndex !== -1 ? args[nsIndex + 1] : undefined;
const dryRun = args.includes('--dry-run');

if (!namespaceId) {
  console.error('Usage: node scripts/migrate-kv-per-user.mjs --namespace-id <id> [--dry-run]');
  process.exit(1);
}

// Must match src/lib/auth-service.ts
const USER_PREFIX = 'ctf:user:';
const EMAIL_INDEX_PREFIX = 'ctf:user-email:';
const PASSWORD_PREFIX = 'ctf:password:';
const ACTIVITY_PREFIX = 'ctf:user-active:';
const SCHEMA_VERSION_KEY = 'ctf:schema-version';
const CURRENT_SCHEMA_VERSION = '2';
const METADATA_MAX_BYTES = 1000;

function wrangler(...cmd) {
  return execFileSync('npx', ['wrangler', ...cmd, '--namespace-id', namespaceId, '--remote'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function getJson(key) {
  try {
    const out = wrangler('kv', 'key', 'get', key);
    return out.trim() ? JSON.parse(out) : null;
  } catch (error) {
    if (/not found/i.test(String(error.stderr))) return null;
    throw error;
  }
}

function listKeys(prefix) {
  return new Set(JSON.parse(wrangler('kv', 'key', 'list', '--prefix', prefix)).map((k) => k.name));
}

// Mirrors listMetadata() in auth-service.ts
function listMetadata(user) {
  if (Buffer.byteLength(JSON.stringify(user)) <= METADATA_MAX_BYTES) return user;
  return {
    id: user.id,
    displayName: String(user.displayName || '').slice(0, 100),
    role: user.role,
    status: user.status,
    totalScore: user.totalScore,
    levelsCompleted: user.levelsCompleted,
    bestTime: user.bestTime,
    partial: true,
  };
}

const users = getJson('ctf:users') || [];
const passwords = getJson('ctf:passwords') || {};
const existing = new Set([
  ...listKeys(USER_PREFIX),
  ...listKeys(EMAIL_INDEX_PREFIX),
  ...listKeys(PASSWORD_PREFIX),
  ...listKeys(ACTIVITY_PREFIX),
]);

const entries = [];
const add = (key, value, metadata) => {
  if (existing.has(key)) return;
  existing.add(key);
  entries.push(metadata === undefined ? { key, value } : { key, value, metadata });
};

for (const user of users) {
  const { lastActiveAt, ...record } = user;
  add(`${USER_PREFIX}${user.id}`, JSON.stringify(record), listMetadata(record));
  add(`${EMAIL_INDEX_PREFIX}${String(user.email).toLowerCase()}`, user.id);
  if (lastActiveAt) {
    add(`${ACTIVITY_PREFIX}${user.id}`, lastActiveAt, { lastActiveAt });
  }
}
for (const [email, hash] of Object.entries(passwords)) {
  add(`${PASSWORD_PREFIX}${email.toLowerCase()}`, hash);
}

console.log(
  `Namespace ${namespaceId}: ${users.length} legacy users, ${Object.keys(passwords).length} legacy passwords, ` +
  `${entries.length} keys to write (${existing.size - entries.length} already present).`
);

if (dryRun) {
  for (const e of entries) console.log(`  would write ${e.key}`);
  process.exit(0);
}

if (entries.length > 0) {
  const dir = mkdtempSync(join(tmpdir(), 'ctf-migrate-'));
  const file = join(dir, 'bulk.json');
  try {
    writeFileSync(file, JSON.stringify(entries));
    wrangler('kv', 'bulk', 'put', file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

wrangler('kv', 'key', 'put', SCHEMA_VERSION_KEY, CURRENT_SCHEMA_VERSION);
console.log('Migration complete; legacy keys retired (left in place as backup).');
