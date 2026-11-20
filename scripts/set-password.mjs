#!/usr/bin/env node
// =============================================================================
// Admin tool: set a user's password directly in KV
// =============================================================================
// The app has no admin password-reset flow, and ADMIN_PASSWORD is only read
// when the superadmin account is first created, so changing that env var does
// nothing for an existing account. This script prompts for a new password
// (hidden input, never passed on the command line), hashes it in the same
// PBKDF2 format as src/lib/auth-service.ts, writes `ctf:password:{email}`,
// and clears any `ctf:login-attempt:{email}` lockout.
//
// Usage:
//   node scripts/set-password.mjs --namespace-id <id> --email <email>
//
// Requires an authenticated wrangler (`npx wrangler login`, or
// CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID in the environment).
// =============================================================================

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto as crypto } from 'node:crypto';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i !== -1 ? args[i + 1] : undefined;
};
const namespaceId = arg('--namespace-id');
const email = arg('--email')?.trim().toLowerCase();

if (!namespaceId || !email) {
  console.error('Usage: node scripts/set-password.mjs --namespace-id <id> --email <email>');
  process.exit(1);
}

// Must match src/lib/auth-service.ts
const EMAIL_INDEX_PREFIX = 'ctf:user-email:';
const PASSWORD_PREFIX = 'ctf:password:';
const LOGIN_ATTEMPT_PREFIX = 'ctf:login-attempt:';
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_SALT_BYTES = 16;
const PBKDF2_HASH_BITS = 256;

function wrangler(...cmd) {
  return execFileSync('npx', ['wrangler', ...cmd, '--namespace-id', namespaceId, '--remote'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function getKey(key) {
  try {
    return wrangler('kv', 'key', 'get', key).trim() || null;
  } catch (error) {
    if (/not found/i.test(String(error.stderr))) return null;
    throw error;
  }
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let input = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off('data', onData);
        stdout.write('\n');
        resolve(input);
      } else if (ch === '\u0003') {
        stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        input = input.slice(0, -1);
      } else {
        input += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(PBKDF2_SALT_BYTES));
  const keyMaterial = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    PBKDF2_HASH_BITS
  );
  const b64 = (u8) => btoa(String.fromCharCode(...u8));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}

const userId = getKey(`${EMAIL_INDEX_PREFIX}${email}`);
if (!userId) {
  console.error(`No user found for ${email} in namespace ${namespaceId}.`);
  process.exit(1);
}
console.log(`Found ${email} (${userId}).`);

const password = await promptHidden('New password: ');
const confirm = await promptHidden('Confirm password: ');
if (password !== confirm) {
  console.error('Passwords do not match. Nothing changed.');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Password must be at least 8 characters. Nothing changed.');
  process.exit(1);
}

// Write via --path so the hash never appears in the process list.
const dir = mkdtempSync(join(tmpdir(), 'ctf-pw-'));
try {
  const file = join(dir, 'hash');
  writeFileSync(file, await hashPassword(password), { mode: 0o600 });
  wrangler('kv', 'key', 'put', `${PASSWORD_PREFIX}${email}`, '--path', file);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (getKey(`${LOGIN_ATTEMPT_PREFIX}${email}`)) {
  wrangler('kv', 'key', 'delete', `${LOGIN_ATTEMPT_PREFIX}${email}`);
  console.log('Cleared failed-login lockout.');
}

console.log(`Password updated for ${email}. KV can take up to a minute to propagate.`);
