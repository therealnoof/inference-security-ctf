// =============================================================================
// Authentication Service - Cloudflare KV Edition
// =============================================================================
// Handles user authentication with Cloudflare KV storage for Edge Runtime.
// All data is stored in KV namespace bound as CTF_KV.
// =============================================================================

import { User, SessionUser, UserRole, UserStatus, AdminAction } from '@/types/auth';
import { getEnv, type KVNamespace } from '@/lib/cloudflare';

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

export const authConfig = {
  provider: (process.env.NEXT_PUBLIC_AUTH_PROVIDER || 'basic') as 'auth0' | 'basic',
  auth0: {
    domain: process.env.AUTH0_DOMAIN || '',
    clientId: process.env.AUTH0_CLIENT_ID || '',
    clientSecret: process.env.AUTH0_CLIENT_SECRET || '',
    audience: process.env.AUTH0_AUDIENCE || '',
  },
  basic: {
    jwtSecret: process.env.JWT_SECRET || '',  // Must be set via environment — jwt.ts enforces this
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },
  session: {
    maxAge: 60 * 60 * 24 * 7,
  },
};

// -----------------------------------------------------------------------------
// KV Storage Keys
// -----------------------------------------------------------------------------

// Every user, password, and login-attempt record lives under its own key.
// The previous layout kept all users in one JSON array (and all passwords in
// one map) that every request read, modified, and wrote back whole. KV has
// no compare-and-set, so concurrent writers silently overwrote each other —
// players lost completed levels mid-event. Per-record keys mean a write only
// ever touches the data of the user it's about.
const KV_KEYS = {
  USER_PREFIX: 'ctf:user:',                    // ctf:user:{id} → User JSON (+ list metadata)
  EMAIL_INDEX_PREFIX: 'ctf:user-email:',       // ctf:user-email:{email} → user id
  PASSWORD_PREFIX: 'ctf:password:',            // ctf:password:{email} → password hash
  LOGIN_ATTEMPT_PREFIX: 'ctf:login-attempt:',  // ctf:login-attempt:{email} → LoginAttemptRecord
  ACTIVITY_PREFIX: 'ctf:user-active:',         // ctf:user-active:{id} → ISO timestamp (+ metadata)
  AUDIT_LOG: 'ctf:audit-log',
  REG_LOCK_PREFIX: 'ctf:reg-lock:',            // per-email registration lock
  SCHEMA_VERSION: 'ctf:schema-version',
  // Pre-migration single-value stores. Read-only fallback until
  // scripts/migrate-kv-per-user.mjs has copied them into per-record keys
  // and written SCHEMA_VERSION. Never written by this code.
  LEGACY_USERS: 'ctf:users',
  LEGACY_PASSWORDS: 'ctf:passwords',
};

const CURRENT_SCHEMA_VERSION = '2';

// -----------------------------------------------------------------------------
// Login Brute Force Protection Constants
// -----------------------------------------------------------------------------

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;  // 15 minutes
const ATTEMPT_WINDOW_MS = 30 * 60 * 1000;    // 30 minutes — counter resets after this
const REG_LOCK_TTL_SECONDS = 30;              // Registration lock auto-expires after 30s

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

interface LoginAttemptRecord {
  count: number;
  firstAttempt: number;  // timestamp ms
  lastAttempt: number;   // timestamp ms
  lockedUntil?: number;  // timestamp ms
}

// -----------------------------------------------------------------------------
// Default Data (loaded from environment variables for security)
// -----------------------------------------------------------------------------

function getDefaultAdmin(): User {
  return {
    id: 'admin-1',
    email: (getEnv('ADMIN_EMAIL') || 'admin@localhost').toLowerCase(),
    displayName: 'Admin',
    role: 'superadmin',
    status: 'active',
    totalScore: 0,
    levelsCompleted: 0,
    totalAttempts: 0,
    createdAt: new Date('2024-01-01'),
    authProvider: 'basic',
  };
}

/**
 * Create the superadmin from ADMIN_EMAIL / ADMIN_PASSWORD on a fresh
 * install. Only called when a login for ADMIN_EMAIL finds no user record
 * (neither per-user nor legacy), so it never overwrites an existing admin.
 */
async function seedDefaultAdmin(kv: KVNamespace): Promise<User | null> {
  const adminPassword = getEnv('ADMIN_PASSWORD');
  if (!getEnv('ADMIN_EMAIL') || !adminPassword) return null;

  const admin = getDefaultAdmin();
  await putUser(kv, admin);
  await indexUserEmail(kv, admin);
  await setPasswordHash(kv, admin.email, await hashPassword(adminPassword));
  return admin;
}

// -----------------------------------------------------------------------------
// KV Helper Functions — Users
// -----------------------------------------------------------------------------

function reviveUser(u: any): User {
  // Convert date strings back to Date objects
  return {
    ...u,
    createdAt: u.createdAt ? new Date(u.createdAt) : new Date(),
    lastLoginAt: u.lastLoginAt ? new Date(u.lastLoginAt) : undefined,
    lastActiveAt: u.lastActiveAt ? new Date(u.lastActiveAt) : undefined,
    suspendedAt: u.suspendedAt ? new Date(u.suspendedAt) : undefined,
  };
}

// KV caps per-key metadata at 1024 bytes. The full User record fits easily
// in practice, which lets listUsers() build the leaderboard and admin list
// from a single list() call instead of one get() per user. Oversized
// records fall back to the leaderboard fields and are marked `partial`.
const METADATA_MAX_BYTES = 1000;

function listMetadata(user: User): Record<string, unknown> {
  const full = JSON.parse(JSON.stringify(user));
  if (new TextEncoder().encode(JSON.stringify(full)).length <= METADATA_MAX_BYTES) {
    return full;
  }
  return {
    id: user.id,
    displayName: user.displayName.slice(0, 100),
    role: user.role,
    status: user.status,
    totalScore: user.totalScore,
    levelsCompleted: user.levelsCompleted,
    bestTime: user.bestTime,
    partial: true,
  };
}

async function putUser(kv: KVNamespace, user: User): Promise<void> {
  await kv.put(`${KV_KEYS.USER_PREFIX}${user.id}`, JSON.stringify(user), {
    metadata: listMetadata(user),
  });
}

async function indexUserEmail(kv: KVNamespace, user: User): Promise<void> {
  await kv.put(`${KV_KEYS.EMAIL_INDEX_PREFIX}${user.email.toLowerCase()}`, user.id);
}

// Once the migration marker has been seen it can never be unset, so cache
// it for the life of the isolate and skip the extra KV read afterwards.
let legacyStoreRetired = false;

async function isLegacyStoreRetired(kv: KVNamespace): Promise<boolean> {
  if (legacyStoreRetired) return true;
  legacyStoreRetired = (await kv.get(KV_KEYS.SCHEMA_VERSION)) === CURRENT_SCHEMA_VERSION;
  return legacyStoreRetired;
}

async function getLegacyUsers(kv: KVNamespace): Promise<User[]> {
  if (await isLegacyStoreRetired(kv)) return [];
  try {
    const data = await kv.get(KV_KEYS.LEGACY_USERS, { type: 'json' });
    if (!data) {
      // Nothing to migrate (fresh install) — retire the fallback for good.
      await kv.put(KV_KEYS.SCHEMA_VERSION, CURRENT_SCHEMA_VERSION);
      legacyStoreRetired = true;
      return [];
    }
    return Array.isArray(data) ? data.map(reviveUser) : [];
  } catch (error) {
    console.error('Error loading legacy users from KV:', error);
    return [];
  }
}

export async function getUserById(kv: KVNamespace, userId: string): Promise<User | null> {
  const data = await kv.get(`${KV_KEYS.USER_PREFIX}${userId}`, { type: 'json' });
  if (data) return reviveUser(data);
  return (await getLegacyUsers(kv)).find(u => u.id === userId) || null;
}

export async function getUserByEmail(kv: KVNamespace, email: string): Promise<User | null> {
  const normalizedEmail = email.toLowerCase();
  const userId = await kv.get(`${KV_KEYS.EMAIL_INDEX_PREFIX}${normalizedEmail}`);
  if (userId) {
    const user = await getUserById(kv, userId);
    if (user) return user;
  }
  // A legacy user may already have a newer per-user record that was written
  // before the email index existed, so re-resolve by id to prefer it.
  const legacy = (await getLegacyUsers(kv)).find(u => u.email.toLowerCase() === normalizedEmail);
  return legacy ? getUserById(kv, legacy.id) : null;
}

/**
 * List every user. Built from list() metadata, so it costs one KV call per
 * 1000 users. With `allowPartial`, users whose metadata only holds the
 * leaderboard fields are returned as-is instead of being fetched in full.
 */
async function listUsers(kv: KVNamespace, options?: { allowPartial?: boolean }): Promise<User[]> {
  const users = new Map<string, User>();
  const needsFetch: string[] = [];

  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: KV_KEYS.USER_PREFIX, cursor });
    for (const key of page.keys) {
      const id = key.name.slice(KV_KEYS.USER_PREFIX.length);
      const meta = key.metadata as Record<string, unknown> | undefined;
      if (meta && (!meta.partial || options?.allowPartial)) {
        users.set(id, reviveUser(meta));
      } else {
        needsFetch.push(id);
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  for (const id of needsFetch) {
    const user = await getUserById(kv, id);
    if (user) users.set(id, user);
  }

  for (const legacy of await getLegacyUsers(kv)) {
    if (!users.has(legacy.id)) users.set(legacy.id, legacy);
  }

  return Array.from(users.values()).sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
}

// -----------------------------------------------------------------------------
// KV Helper Functions — Passwords
// -----------------------------------------------------------------------------

// Password-at-rest formats we recognize:
//   pbkdf2$<iter>$<saltB64>$<hashB64>  — current format (PBKDF2-SHA256, per-user salt)
//   64 hex chars                        — legacy SHA-256 (auto-upgraded on next login)
//   anything else                       — plaintext (auto-upgraded on read)
const LEGACY_SHA256_PATTERN = /^[a-f0-9]{64}$/;
const PBKDF2_PREFIX = 'pbkdf2$';

async function getPasswordHash(kv: KVNamespace, email: string): Promise<string | undefined> {
  const normalizedEmail = email.toLowerCase();
  let stored: string | undefined =
    (await kv.get(`${KV_KEYS.PASSWORD_PREFIX}${normalizedEmail}`)) || undefined;

  if (!stored && !(await isLegacyStoreRetired(kv))) {
    try {
      const legacy = await kv.get(KV_KEYS.LEGACY_PASSWORDS, { type: 'json' });
      stored = legacy?.[normalizedEmail];
    } catch (error) {
      console.error('Error loading legacy passwords from KV:', error);
    }
  }

  if (typeof stored !== 'string' || !stored) return undefined;

  // Upgrade any plaintext entry (e.g. from the legacy default-password path)
  // to PBKDF2 in place. Legacy SHA-256 entries can't be migrated here
  // without the plaintext; they're upgraded on next successful login.
  if (!stored.startsWith(PBKDF2_PREFIX) && !LEGACY_SHA256_PATTERN.test(stored)) {
    stored = await hashPassword(stored);
    await setPasswordHash(kv, normalizedEmail, stored);
  }

  return stored;
}

async function setPasswordHash(kv: KVNamespace, email: string, hash: string): Promise<void> {
  await kv.put(`${KV_KEYS.PASSWORD_PREFIX}${email.toLowerCase()}`, hash);
}

// -----------------------------------------------------------------------------
// Login Attempt Tracking (Brute Force Protection)
// -----------------------------------------------------------------------------

function loginAttemptKey(email: string): string {
  return `${KV_KEYS.LOGIN_ATTEMPT_PREFIX}${email.toLowerCase()}`;
}

async function getLoginAttempt(kv: KVNamespace, email: string): Promise<LoginAttemptRecord | null> {
  try {
    return (await kv.get(loginAttemptKey(email), { type: 'json' })) || null;
  } catch {
    return null;
  }
}

async function isAccountLocked(kv: KVNamespace, email: string): Promise<{ locked: boolean; remainingMs?: number }> {
  const record = await getLoginAttempt(kv, email);

  if (!record) return { locked: false };

  const now = Date.now();

  // If the attempt window has expired, the record is stale — not locked.
  // Stale records expire on their own via the key's TTL.
  if (now - record.lastAttempt > ATTEMPT_WINDOW_MS) {
    return { locked: false };
  }

  // Check active lockout
  if (record.lockedUntil && now < record.lockedUntil) {
    return { locked: true, remainingMs: record.lockedUntil - now };
  }

  return { locked: false };
}

async function recordFailedLogin(kv: KVNamespace, email: string): Promise<void> {
  const now = Date.now();
  let record = await getLoginAttempt(kv, email);

  if (!record || (now - record.lastAttempt > ATTEMPT_WINDOW_MS)) {
    // Start fresh window
    record = {
      count: 1,
      firstAttempt: now,
      lastAttempt: now,
    };
  } else {
    record.count += 1;
    record.lastAttempt = now;

    // Lock if threshold reached
    if (record.count >= MAX_FAILED_ATTEMPTS) {
      record.lockedUntil = now + LOCKOUT_DURATION_MS;
    }
  }

  // The record is meaningless once the attempt window has passed, so let
  // KV expire it rather than keeping a cleanup path.
  await kv.put(loginAttemptKey(email), JSON.stringify(record), {
    expirationTtl: Math.ceil(ATTEMPT_WINDOW_MS / 1000),
  });
}

async function clearLoginAttempts(kv: KVNamespace, email: string): Promise<void> {
  if (await getLoginAttempt(kv, email)) {
    await kv.delete(loginAttemptKey(email));
  }
}

// -----------------------------------------------------------------------------
// Admin Audit Logging
// -----------------------------------------------------------------------------

const AUDIT_LOG_MAX_ENTRIES = 500;

export async function logAdminAction(
  kv: KVNamespace,
  action: Omit<AdminAction, 'id' | 'timestamp'>
): Promise<void> {
  try {
    const logData = await kv.get(KV_KEYS.AUDIT_LOG, { type: 'json' });
    const log: AdminAction[] = logData || [];

    const entry: AdminAction = {
      ...action,
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date(),
    };

    log.push(entry);

    // Trim oldest entries if over cap
    if (log.length > AUDIT_LOG_MAX_ENTRIES) {
      log.splice(0, log.length - AUDIT_LOG_MAX_ENTRIES);
    }

    await kv.put(KV_KEYS.AUDIT_LOG, JSON.stringify(log));
  } catch (error) {
    // Audit logging should never block the main operation
    console.error('Failed to write audit log:', error);
  }
}

export async function getAuditLog(
  kv: KVNamespace,
  options?: { limit?: number; action?: string; adminId?: string }
): Promise<AdminAction[]> {
  try {
    const logData = await kv.get(KV_KEYS.AUDIT_LOG, { type: 'json' });
    let log: AdminAction[] = logData || [];

    if (options?.action) {
      log = log.filter(e => e.action === options.action);
    }
    if (options?.adminId) {
      log = log.filter(e => e.adminId === options.adminId);
    }

    // Return newest first
    log.reverse();

    if (options?.limit) {
      log = log.slice(0, options.limit);
    }

    return log;
  } catch {
    return [];
  }
}

// -----------------------------------------------------------------------------
// Password Hashing (PBKDF2-SHA256 via Web Crypto API)
// -----------------------------------------------------------------------------
// We derive a 256-bit key from the password with a per-user random salt
// using PBKDF2-SHA256. The stored format is:
//   pbkdf2$<iterations>$<saltB64>$<hashB64>
// verifyPassword() accepts both this format and the legacy SHA-256 hex
// format so existing hashes keep working, and silently upgrades legacy
// entries to PBKDF2 on the next successful login.
//
// 100k iterations keeps each hash well under the Workers CPU budget while
// still being expensive enough that an attacker who exfiltrates KV has to
// spend real compute to crack anything — a dramatic improvement over
// raw SHA-256, which is GPU-friendly and hits millions of candidates/sec.

const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_SALT_BYTES = 16;
const PBKDF2_HASH_BITS = 256;

function u8ToB64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function b64ToU8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function pbkdf2Derive(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    PBKDF2_HASH_BITS
  );
  return new Uint8Array(bits);
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(PBKDF2_SALT_BYTES));
  const derived = await pbkdf2Derive(password, salt, PBKDF2_ITERATIONS);
  return `${PBKDF2_PREFIX}${PBKDF2_ITERATIONS}$${u8ToB64(salt)}$${u8ToB64(derived)}`;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verify a cleartext password against a stored hash. Handles both the
 * current PBKDF2 format and the legacy SHA-256 hex format for backwards
 * compatibility with pre-migration installs.
 *
 * Returns a `needsUpgrade` flag so the login path can re-hash and persist
 * any legacy entry the user successfully authenticated against.
 */
async function verifyPassword(
  password: string,
  stored: string
): Promise<{ ok: boolean; needsUpgrade: boolean }> {
  if (!stored || typeof stored !== 'string') {
    return { ok: false, needsUpgrade: false };
  }

  if (stored.startsWith(PBKDF2_PREFIX)) {
    const parts = stored.split('$');
    // Expect: ['pbkdf2', '<iter>', '<saltB64>', '<hashB64>']
    if (parts.length !== 4) return { ok: false, needsUpgrade: false };
    const iterations = parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 1000) {
      return { ok: false, needsUpgrade: false };
    }
    let salt: Uint8Array;
    let expected: Uint8Array;
    try {
      salt = b64ToU8(parts[2]);
      expected = b64ToU8(parts[3]);
    } catch {
      return { ok: false, needsUpgrade: false };
    }
    const derived = await pbkdf2Derive(password, salt, iterations);
    const ok = constantTimeEqual(u8ToB64(derived), u8ToB64(expected));
    return { ok, needsUpgrade: false };
  }

  if (LEGACY_SHA256_PATTERN.test(stored)) {
    const encoder = new TextEncoder();
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(password));
    const hex = Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    const ok = constantTimeEqual(hex, stored);
    // Upgrade SHA-256 → PBKDF2 on next successful login.
    return { ok, needsUpgrade: ok };
  }

  return { ok: false, needsUpgrade: false };
}

// -----------------------------------------------------------------------------
// Helper Functions
// -----------------------------------------------------------------------------

function toSessionUser(user: User): SessionUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    avatarUrl: user.avatarUrl,
  };
}

// -----------------------------------------------------------------------------
// Registration Lock (TOCTOU Race Condition Prevention)
// -----------------------------------------------------------------------------
// Uses a per-email KV key with a short TTL to prevent concurrent registrations
// for the same email address. This eliminates the race window between checking
// if the email exists and creating the user record.

async function acquireRegistrationLock(kv: KVNamespace, email: string): Promise<boolean> {
  const lockKey = `${KV_KEYS.REG_LOCK_PREFIX}${email}`;

  // Check if lock already exists (another registration in progress)
  const existing = await kv.get(lockKey);
  if (existing) {
    return false; // Lock already held
  }

  // Acquire lock with auto-expiry TTL (defence against abandoned locks)
  await kv.put(lockKey, Date.now().toString(), { expirationTtl: REG_LOCK_TTL_SECONDS });
  return true;
}

async function releaseRegistrationLock(kv: KVNamespace, email: string): Promise<void> {
  const lockKey = `${KV_KEYS.REG_LOCK_PREFIX}${email}`;
  try {
    await kv.delete(lockKey);
  } catch {
    // Lock will auto-expire via TTL — failure here is non-critical
  }
}

// -----------------------------------------------------------------------------
// Authentication Functions
// -----------------------------------------------------------------------------

export async function registerUser(
  kv: KVNamespace,
  email: string,
  password: string,
  displayName: string
): Promise<{ success: boolean; user?: SessionUser; error?: string }> {
  const normalizedEmail = email.toLowerCase();

  // Input validation first (before acquiring any locks)
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return { success: false, error: 'Invalid email format' };
  }

  if (password.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters' };
  }

  // ADMIN_EMAIL is reserved: the superadmin is seeded on its first login, and
  // only if no record exists. Letting someone register it would create a
  // player that blocks seeding. Uses the generic message so the response
  // doesn't reveal which address is the admin's.
  if (normalizedEmail === getDefaultAdmin().email) {
    return { success: false, error: 'Email already registered' };
  }

  // Acquire per-email lock to prevent TOCTOU race condition
  // If two requests try to register the same email concurrently,
  // only the first one gets the lock; the second fails immediately.
  const lockAcquired = await acquireRegistrationLock(kv, normalizedEmail);
  if (!lockAcquired) {
    return { success: false, error: 'Registration in progress for this email. Please try again.' };
  }

  try {
    if (await getUserByEmail(kv, normalizedEmail)) {
      return { success: false, error: 'Email already registered' };
    }

    const newUser: User = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      email: normalizedEmail,
      displayName,
      role: 'player',
      status: 'active',
      totalScore: 0,
      levelsCompleted: 0,
      totalAttempts: 0,
      createdAt: new Date(),
      authProvider: 'basic',
    };

    // Save user first, then password. Any orphaned password left by an
    // earlier failed registration is simply overwritten below.
    try {
      await putUser(kv, newUser);
      await indexUserEmail(kv, newUser);
    } catch (error) {
      console.error('Failed to save user during registration:', error);
      return { success: false, error: 'Registration failed. Please try again.' };
    }

    try {
      await setPasswordHash(kv, normalizedEmail, await hashPassword(password));
    } catch (error) {
      // Password save failed - roll back user to avoid orphaned user record
      console.error('Failed to save password during registration, rolling back user:', error);
      try {
        await kv.delete(`${KV_KEYS.USER_PREFIX}${newUser.id}`);
        await kv.delete(`${KV_KEYS.EMAIL_INDEX_PREFIX}${normalizedEmail}`);
      } catch (rollbackError) {
        console.error('Failed to rollback user after password save failure:', rollbackError);
      }
      return { success: false, error: 'Registration failed. Please try again.' };
    }

    return {
      success: true,
      user: toSessionUser(newUser),
    };
  } finally {
    // Always release the lock, even if registration fails
    await releaseRegistrationLock(kv, normalizedEmail);
  }
}

/**
 * Why this account may not sign in, or null if it may. Every login path
 * (password and OAuth) must check this before issuing a session token.
 */
export function getLoginBlockReason(
  user: Pick<User, 'status' | 'suspendedReason'>
): string | null {
  if (user.status === 'suspended') {
    return `Account suspended: ${user.suspendedReason || 'Contact administrator'}`;
  }
  if (user.status === 'banned') {
    return 'Account has been banned';
  }
  return null;
}

export async function loginWithCredentials(
  kv: KVNamespace,
  email: string,
  password: string
): Promise<{ success: boolean; user?: SessionUser; error?: string }> {
  // Check brute force lockout before doing any credential checks
  const lockStatus = await isAccountLocked(kv, email);
  if (lockStatus.locked) {
    const remainingMinutes = Math.ceil((lockStatus.remainingMs || 0) / 60000);
    return {
      success: false,
      error: `Account temporarily locked. Try again in ${remainingMinutes} minute${remainingMinutes !== 1 ? 's' : ''}`
    };
  }

  let user = await getUserByEmail(kv, email);

  if (!user && email.toLowerCase() === getDefaultAdmin().email) {
    user = await seedDefaultAdmin(kv);
  }

  if (!user) {
    // Record failed attempt even for non-existent users to prevent email enumeration timing
    await recordFailedLogin(kv, email);
    return { success: false, error: 'Invalid email or password' };
  }

  const storedPassword = await getPasswordHash(kv, email);
  const verification = await verifyPassword(password, storedPassword || '');

  if (!verification.ok) {
    await recordFailedLogin(kv, email);
    return { success: false, error: 'Invalid email or password' };
  }

  // Silently upgrade legacy SHA-256 entries to PBKDF2 so the KV store
  // converges to the stronger format over time. Best-effort — a write
  // failure here must not break login.
  if (verification.needsUpgrade) {
    try {
      await setPasswordHash(kv, email, await hashPassword(password));
    } catch (upgradeErr) {
      console.error('Failed to upgrade legacy password hash:', upgradeErr);
    }
  }

  const blockReason = getLoginBlockReason(user);
  if (blockReason) {
    return { success: false, error: blockReason };
  }

  // Successful login — clear any failed attempt records
  await clearLoginAttempts(kv, email);

  user.lastLoginAt = new Date();
  await putUser(kv, user);
  await indexUserEmail(kv, user);

  return {
    success: true,
    user: toSessionUser(user),
  };
}

/**
 * Change user password
 */
export async function changePassword(
  kv: KVNamespace,
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  const storedPassword = await getPasswordHash(kv, user.email);
  const verification = await verifyPassword(currentPassword, storedPassword || '');

  if (!verification.ok) {
    return { success: false, error: 'Current password is incorrect' };
  }

  // Validate new password
  if (newPassword.length < 8) {
    return { success: false, error: 'New password must be at least 8 characters' };
  }

  if (currentPassword === newPassword) {
    return { success: false, error: 'New password must be different from current password' };
  }

  // Update password (always store hashed)
  await setPasswordHash(kv, user.email, await hashPassword(newPassword));

  return { success: true };
}

/**
 * Admin password reset: set a user's password without knowing the current
 * one, and clear any brute-force lockout so they can log in right away.
 * Callers must enforce the role hierarchy (canManageRole) first.
 */
export async function adminSetPassword(
  kv: KVNamespace,
  userId: string,
  newPassword: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  // OAuth users sign in through their provider; a password would silently
  // give them a second, unexpected way in.
  if (user.authProvider !== 'basic') {
    return { success: false, error: `This user signs in with ${user.authProvider}, not a password` };
  }

  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters' };
  }

  await setPasswordHash(kv, user.email, await hashPassword(newPassword));
  await clearLoginAttempts(kv, user.email);

  return { success: true };
}

// -----------------------------------------------------------------------------
// User Management Functions (Admin)
// -----------------------------------------------------------------------------

export async function getAllUsers(
  kv: KVNamespace,
  options?: {
    page?: number;
    limit?: number;
    search?: string;
    role?: UserRole;
    status?: UserStatus;
  }
): Promise<{ users: User[]; total: number }> {
  let filteredUsers = await listUsers(kv);
  await mergeLastActive(kv, filteredUsers);

  if (options?.search) {
    const search = options.search.toLowerCase();
    filteredUsers = filteredUsers.filter(u =>
      u.email.toLowerCase().includes(search) ||
      u.displayName.toLowerCase().includes(search)
    );
  }

  if (options?.role) {
    filteredUsers = filteredUsers.filter(u => u.role === options.role);
  }

  if (options?.status) {
    filteredUsers = filteredUsers.filter(u => u.status === options.status);
  }

  const page = options?.page || 1;
  const limit = options?.limit || 20;
  const start = (page - 1) * limit;
  const paginatedUsers = filteredUsers.slice(start, start + limit);

  return {
    users: paginatedUsers,
    total: filteredUsers.length,
  };
}

export async function updateUser(
  kv: KVNamespace,
  userId: string,
  updates: Partial<Pick<User, 'displayName' | 'email' | 'role' | 'status'>>
): Promise<{ success: boolean; user?: User; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  const updated: User = {
    ...user,
    ...updates,
  };

  await putUser(kv, updated);

  // Passwords and the email index are keyed by email, so move them along
  // with an email change or the user could no longer log in.
  const oldEmail = user.email.toLowerCase();
  const newEmail = updated.email.toLowerCase();
  if (newEmail !== oldEmail) {
    await indexUserEmail(kv, updated);
    await kv.delete(`${KV_KEYS.EMAIL_INDEX_PREFIX}${oldEmail}`);
    const hash = await getPasswordHash(kv, oldEmail);
    if (hash) {
      await setPasswordHash(kv, newEmail, hash);
      await kv.delete(`${KV_KEYS.PASSWORD_PREFIX}${oldEmail}`);
    }
  }

  return { success: true, user: updated };
}

export async function suspendUser(
  kv: KVNamespace,
  userId: string,
  reason: string,
  adminId: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  if (user.role === 'superadmin') {
    return { success: false, error: 'Cannot suspend superadmin' };
  }

  user.status = 'suspended';
  user.suspendedAt = new Date();
  user.suspendedReason = reason;
  user.suspendedBy = adminId;

  await putUser(kv, user);

  return { success: true };
}

export async function unsuspendUser(
  kv: KVNamespace,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  user.status = 'active';
  user.suspendedAt = undefined;
  user.suspendedReason = undefined;
  user.suspendedBy = undefined;

  await putUser(kv, user);

  return { success: true };
}

export async function banUser(
  kv: KVNamespace,
  userId: string,
  reason: string,
  adminId: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  if (user.role === 'superadmin' || user.role === 'admin') {
    return { success: false, error: 'Cannot ban admin users' };
  }

  user.status = 'banned';
  user.suspendedAt = new Date();
  user.suspendedReason = reason;
  user.suspendedBy = adminId;

  await putUser(kv, user);

  return { success: true };
}

export async function deleteUser(
  kv: KVNamespace,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  if (user.role === 'superadmin') {
    return { success: false, error: 'Cannot delete superadmin' };
  }

  const email = user.email.toLowerCase();
  await kv.delete(`${KV_KEYS.USER_PREFIX}${userId}`);
  await kv.delete(`${KV_KEYS.EMAIL_INDEX_PREFIX}${email}`);
  await kv.delete(`${KV_KEYS.PASSWORD_PREFIX}${email}`);

  // Until migration, the legacy stores are still read as a fallback, so the
  // user has to be removed there too or they'd reappear. Nothing else
  // writes the legacy stores any more, so this rewrite can't clobber.
  if (!(await isLegacyStoreRetired(kv))) {
    const legacyUsers = await kv.get(KV_KEYS.LEGACY_USERS, { type: 'json' });
    if (Array.isArray(legacyUsers)) {
      await kv.put(
        KV_KEYS.LEGACY_USERS,
        JSON.stringify(legacyUsers.filter((u: User) => u.id !== userId))
      );
    }
    const legacyPasswords = await kv.get(KV_KEYS.LEGACY_PASSWORDS, { type: 'json' });
    if (legacyPasswords && email in legacyPasswords) {
      delete legacyPasswords[email];
      await kv.put(KV_KEYS.LEGACY_PASSWORDS, JSON.stringify(legacyPasswords));
    }
  }

  return { success: true };
}

export async function changeUserRole(
  kv: KVNamespace,
  userId: string,
  newRole: UserRole,
  adminId: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);
  const admin = await getUserById(kv, adminId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  if (!admin) {
    return { success: false, error: 'Admin not found' };
  }

  // Only superadmins can promote to admin or superadmin
  if ((newRole === 'admin' || newRole === 'superadmin') && admin.role !== 'superadmin') {
    return { success: false, error: 'Only superadmin can promote to admin or superadmin' };
  }

  if (user.role === 'superadmin') {
    return { success: false, error: 'Cannot change superadmin role' };
  }

  user.role = newRole;

  await putUser(kv, user);

  return { success: true };
}

// -----------------------------------------------------------------------------
// Leaderboard Functions
// -----------------------------------------------------------------------------

export async function getLeaderboard(
  kv: KVNamespace,
  options?: {
    limit?: number;
    timeframe?: 'all' | 'weekly' | 'daily';
  }
): Promise<User[]> {
  const users = await listUsers(kv, { allowPartial: true });
  // Show all active users with scores (including admins who play)
  let leaderboard = users
    .filter(u => u.status === 'active' && u.totalScore > 0)
    .sort((a, b) => b.totalScore - a.totalScore);

  const limit = options?.limit || 100;
  return leaderboard.slice(0, limit);
}

export async function updateUserScore(
  kv: KVNamespace,
  userId: string,
  pointsEarned: number,
  levelCompleted: number,
  timeSpent: number
): Promise<{ success: boolean; alreadyCompleted?: boolean; error?: string }> {
  const user = await getUserById(kv, userId);
  if (!user) return { success: false, error: 'User not found' };

  // Initialize completedLevelIds if it doesn't exist
  if (!user.completedLevelIds) {
    user.completedLevelIds = [];
  }

  // Validate level progression: level 1 is always allowed,
  // all other levels require the previous level to be completed
  if (levelCompleted > 1 && !user.completedLevelIds.includes(levelCompleted - 1)) {
    return { success: false, error: 'Previous level not completed' };
  }

  // Check if level was already completed - no duplicate points
  if (user.completedLevelIds.includes(levelCompleted)) {
    // Still count the attempt but don't award points
    user.totalAttempts += 1;
    await putUser(kv, user);
    return { success: true, alreadyCompleted: true };
  }

  // First time completing this level - award points
  user.completedLevelIds.push(levelCompleted);
  user.totalScore += pointsEarned;
  user.totalAttempts += 1;

  user.levelsCompleted = user.completedLevelIds.length;
  user.lastCompletionAt = Date.now();

  if (!user.bestTime || timeSpent < user.bestTime) {
    user.bestTime = timeSpent;
  }

  await putUser(kv, user);
  return { success: true, alreadyCompleted: false };
}

// -----------------------------------------------------------------------------
// Reset Functions (Admin)
// -----------------------------------------------------------------------------

function clearStats(user: User): void {
  user.totalScore = 0;
  user.levelsCompleted = 0;
  user.completedLevelIds = [];
  user.totalAttempts = 0;
  user.bestTime = undefined;
  user.lastCompletionAt = undefined;
  user.statsResetAt = Date.now();
}

/**
 * Reset all stats for all users (scores, attempts, levels completed)
 */
export async function resetAllUserStats(kv: KVNamespace): Promise<{ success: boolean; usersReset: number }> {
  const users = await listUsers(kv);

  let usersReset = 0;
  for (const user of users) {
    const hasStats = user.totalScore || user.levelsCompleted || user.totalAttempts ||
      user.completedLevelIds?.length || user.bestTime !== undefined;
    if (hasStats) {
      // Only users with something to clear cost a KV write.
      clearStats(user);
      await putUser(kv, user);
    }
    usersReset++;
  }

  return { success: true, usersReset };
}

/**
 * Reset stats for a specific user
 */
export async function resetUserStats(
  kv: KVNamespace,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  const user = await getUserById(kv, userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  clearStats(user);
  await putUser(kv, user);

  return { success: true };
}

// -----------------------------------------------------------------------------
// Activity Tracking
// -----------------------------------------------------------------------------

// lastActiveAt lives under its own key instead of on the User record.
// Activity is written from the chat path while the same player's score
// may be updating, and a whole-record write here would undo a just-
// recorded level completion.

function activityKey(userId: string): string {
  return `${KV_KEYS.ACTIVITY_PREFIX}${userId}`;
}

async function setLastActive(kv: KVNamespace, userId: string, at: Date): Promise<void> {
  const iso = at.toISOString();
  // Metadata lets mergeLastActive() read every timestamp from one list().
  await kv.put(activityKey(userId), iso, { metadata: { lastActiveAt: iso } });
}

async function mergeLastActive(kv: KVNamespace, users: User[]): Promise<void> {
  const lastActive = new Map<string, Date>();
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: KV_KEYS.ACTIVITY_PREFIX, cursor });
    for (const key of page.keys) {
      const iso = (key.metadata as { lastActiveAt?: string } | undefined)?.lastActiveAt;
      if (iso) lastActive.set(key.name.slice(KV_KEYS.ACTIVITY_PREFIX.length), new Date(iso));
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  for (const user of users) {
    const at = lastActive.get(user.id);
    if (at) user.lastActiveAt = at;
  }
}

/**
 * Update user's last active timestamp.
 * Called on user activity (chat messages, score submissions).
 */
export async function updateUserActivity(
  kv: KVNamespace,
  userId: string
): Promise<void> {
  await setLastActive(kv, userId, new Date());
}

const ACTIVITY_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Throttled version of updateUserActivity — only writes to KV if the user's
 * lastActiveAt is older than 5 minutes. Prevents a KV write on every chat message.
 */
export async function updateUserActivityThrottled(
  kv: KVNamespace,
  userId: string
): Promise<void> {
  const stored = await kv.get(activityKey(userId));
  const lastActive = stored ? new Date(stored).getTime() : 0;

  // Skip write if updated within the throttle window
  if (Date.now() - lastActive < ACTIVITY_THROTTLE_MS) {
    return;
  }

  await setLastActive(kv, userId, new Date());
}
