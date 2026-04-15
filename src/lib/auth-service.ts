// =============================================================================
// Authentication Service - Cloudflare KV Edition
// =============================================================================
// Handles user authentication with Cloudflare KV storage for Edge Runtime.
// All data is stored in KV namespace bound as CTF_KV.
// =============================================================================

import { User, SessionUser, UserRole, UserStatus, AdminAction } from '@/types/auth';
import { getEnv } from '@/lib/cloudflare';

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

const KV_KEYS = {
  USERS: 'ctf:users',
  PASSWORDS: 'ctf:passwords',
  LOGIN_ATTEMPTS: 'ctf:login-attempts',
  AUDIT_LOG: 'ctf:audit-log',
  REG_LOCK_PREFIX: 'ctf:reg-lock:',   // per-email registration lock
};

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

interface StoredData {
  users: User[];
  passwords: Record<string, string>;
}

interface LoginAttemptRecord {
  count: number;
  firstAttempt: number;  // timestamp ms
  lastAttempt: number;   // timestamp ms
  lockedUntil?: number;  // timestamp ms
}

// KV Namespace type (from Cloudflare)
interface KVNamespace {
  get(key: string, options?: { type?: 'text' | 'json' | 'arrayBuffer' | 'stream' }): Promise<any>;
  put(key: string, value: string | ArrayBuffer | ReadableStream, options?: { expiration?: number; expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

// -----------------------------------------------------------------------------
// Default Data (loaded from environment variables for security)
// -----------------------------------------------------------------------------

function getDefaultUsers(): User[] {
  const adminEmail = getEnv('ADMIN_EMAIL') || 'admin@localhost';

  return [
    {
      id: 'admin-1',
      email: adminEmail,
      displayName: 'Admin',
      role: 'superadmin',
      status: 'active',
      totalScore: 0,
      levelsCompleted: 0,
      totalAttempts: 0,
      createdAt: new Date('2024-01-01'),
      authProvider: 'basic',
    },
  ];
}

async function getDefaultPasswords(): Promise<Record<string, string>> {
  const adminEmail = getEnv('ADMIN_EMAIL') || 'admin@localhost';
  const adminPassword = getEnv('ADMIN_PASSWORD') || '';

  // Only return defaults if both email and password are set
  if (!adminEmail || !adminPassword) {
    return {};
  }

  // Always hash the default admin password — never store plaintext in KV.
  return {
    [adminEmail]: await hashPassword(adminPassword),
  };
}

// -----------------------------------------------------------------------------
// KV Helper Functions
// -----------------------------------------------------------------------------

async function getUsers(kv: KVNamespace): Promise<User[]> {
  try {
    const data = await kv.get(KV_KEYS.USERS, { type: 'json' });
    if (!data) {
      // Initialize with defaults
      await kv.put(KV_KEYS.USERS, JSON.stringify(getDefaultUsers()));
      return getDefaultUsers();
    }
    // Convert date strings back to Date objects
    return data.map((u: any) => ({
      ...u,
      createdAt: u.createdAt ? new Date(u.createdAt) : new Date(),
      lastLoginAt: u.lastLoginAt ? new Date(u.lastLoginAt) : undefined,
      lastActiveAt: u.lastActiveAt ? new Date(u.lastActiveAt) : undefined,
      suspendedAt: u.suspendedAt ? new Date(u.suspendedAt) : undefined,
    }));
  } catch (error) {
    console.error('Error loading users from KV:', error);
    return getDefaultUsers();
  }
}

async function saveUsers(kv: KVNamespace, users: User[]): Promise<void> {
  try {
    await kv.put(KV_KEYS.USERS, JSON.stringify(users));
  } catch (error) {
    console.error('Error saving users to KV:', error);
    throw error; // Re-throw to allow callers to handle
  }
}

// Password-at-rest formats we recognize:
//   pbkdf2$<iter>$<saltB64>$<hashB64>  — current format (PBKDF2-SHA256, per-user salt)
//   64 hex chars                        — legacy SHA-256 (auto-upgraded on next login)
//   anything else                       — plaintext (auto-upgraded on KV load)
const LEGACY_SHA256_PATTERN = /^[a-f0-9]{64}$/;
const PBKDF2_PREFIX = 'pbkdf2$';

async function getPasswords(kv: KVNamespace): Promise<Record<string, string>> {
  try {
    const data = await kv.get(KV_KEYS.PASSWORDS, { type: 'json' });
    if (!data) {
      const defaults = await getDefaultPasswords();
      await kv.put(KV_KEYS.PASSWORDS, JSON.stringify(defaults));
      return defaults;
    }

    // One-shot migration: upgrade any plaintext entries (e.g. from the
    // legacy default-password path) to PBKDF2 in place. Entries already
    // in PBKDF2 format no-op. Legacy SHA-256 entries can't be migrated
    // here without the plaintext, so they stay and get upgraded on the
    // next successful login (see verifyPassword).
    let migrated = false;
    for (const email of Object.keys(data)) {
      const value = data[email];
      if (typeof value !== 'string') continue;
      if (value.startsWith(PBKDF2_PREFIX)) continue;
      if (LEGACY_SHA256_PATTERN.test(value)) continue;
      data[email] = await hashPassword(value);
      migrated = true;
    }
    if (migrated) {
      await savePasswords(kv, data);
    }

    return data;
  } catch (error) {
    console.error('Error loading passwords from KV:', error);
    return await getDefaultPasswords();
  }
}

async function savePasswords(kv: KVNamespace, passwords: Record<string, string>): Promise<void> {
  try {
    await kv.put(KV_KEYS.PASSWORDS, JSON.stringify(passwords));
  } catch (error) {
    console.error('Error saving passwords to KV:', error);
    throw error; // Re-throw to allow callers to handle
  }
}

// -----------------------------------------------------------------------------
// Login Attempt Tracking (Brute Force Protection)
// -----------------------------------------------------------------------------

async function getLoginAttempts(kv: KVNamespace): Promise<Record<string, LoginAttemptRecord>> {
  try {
    const data = await kv.get(KV_KEYS.LOGIN_ATTEMPTS, { type: 'json' });
    return data || {};
  } catch {
    return {};
  }
}

async function saveLoginAttempts(kv: KVNamespace, attempts: Record<string, LoginAttemptRecord>): Promise<void> {
  await kv.put(KV_KEYS.LOGIN_ATTEMPTS, JSON.stringify(attempts));
}

async function isAccountLocked(kv: KVNamespace, email: string): Promise<{ locked: boolean; remainingMs?: number }> {
  const attempts = await getLoginAttempts(kv);
  const record = attempts[email.toLowerCase()];

  if (!record) return { locked: false };

  const now = Date.now();

  // If the attempt window has expired, the record is stale — not locked.
  // Don't write to clean up here (read path should not trigger writes).
  // Stale records are harmlessly overwritten on the next failed login.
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
  const attempts = await getLoginAttempts(kv);
  const normalizedEmail = email.toLowerCase();
  const now = Date.now();
  const record = attempts[normalizedEmail];

  if (!record || (now - record.lastAttempt > ATTEMPT_WINDOW_MS)) {
    // Start fresh window
    attempts[normalizedEmail] = {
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

  await saveLoginAttempts(kv, attempts);
}

async function clearLoginAttempts(kv: KVNamespace, email: string): Promise<void> {
  const attempts = await getLoginAttempts(kv);
  delete attempts[email.toLowerCase()];
  await saveLoginAttempts(kv, attempts);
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

  // Acquire per-email lock to prevent TOCTOU race condition
  // If two requests try to register the same email concurrently,
  // only the first one gets the lock; the second fails immediately.
  const lockAcquired = await acquireRegistrationLock(kv, normalizedEmail);
  if (!lockAcquired) {
    return { success: false, error: 'Registration in progress for this email. Please try again.' };
  }

  try {
    const users = await getUsers(kv);
    const passwords = await getPasswords(kv);

    const existingUser = users.find(u => u.email.toLowerCase() === normalizedEmail);
    if (existingUser) {
      return { success: false, error: 'Email already registered' };
    }

    // Check for orphaned password (password exists but no user record)
    // This can happen if a previous registration partially failed
    const hasOrphanedPassword = passwords[normalizedEmail] !== undefined;
    if (hasOrphanedPassword) {
      console.warn(`Cleaning up orphaned password for email: ${normalizedEmail}`);
      delete passwords[normalizedEmail];
      try {
        await savePasswords(kv, passwords);
      } catch (error) {
        console.error('Failed to clean up orphaned password:', error);
        // Continue with registration anyway
      }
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

    // Save user first, then password
    // If user save fails, don't proceed to password
    // If password save fails, roll back the user
    try {
      users.push(newUser);
      await saveUsers(kv, users);
    } catch (error) {
      console.error('Failed to save user during registration:', error);
      return { success: false, error: 'Registration failed. Please try again.' };
    }

    try {
      passwords[normalizedEmail] = await hashPassword(password);
      await savePasswords(kv, passwords);
    } catch (error) {
      // Password save failed - roll back user to avoid orphaned user record
      console.error('Failed to save password during registration, rolling back user:', error);
      const userIndex = users.findIndex(u => u.id === newUser.id);
      if (userIndex !== -1) {
        users.splice(userIndex, 1);
        try {
          await saveUsers(kv, users);
        } catch (rollbackError) {
          console.error('Failed to rollback user after password save failure:', rollbackError);
        }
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

  const users = await getUsers(kv);
  const passwords = await getPasswords(kv);

  const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());

  if (!user) {
    // Record failed attempt even for non-existent users to prevent email enumeration timing
    await recordFailedLogin(kv, email);
    return { success: false, error: 'Invalid email or password' };
  }

  const storedPassword = passwords[email.toLowerCase()];
  const verification = await verifyPassword(password, storedPassword);

  if (!verification.ok) {
    await recordFailedLogin(kv, email);
    return { success: false, error: 'Invalid email or password' };
  }

  // Silently upgrade legacy SHA-256 entries to PBKDF2 so the KV store
  // converges to the stronger format over time. Best-effort — a write
  // failure here must not break login.
  if (verification.needsUpgrade) {
    try {
      passwords[email.toLowerCase()] = await hashPassword(password);
      await savePasswords(kv, passwords);
    } catch (upgradeErr) {
      console.error('Failed to upgrade legacy password hash:', upgradeErr);
    }
  }

  if (user.status === 'suspended') {
    return {
      success: false,
      error: `Account suspended: ${user.suspendedReason || 'Contact administrator'}`
    };
  }

  if (user.status === 'banned') {
    return { success: false, error: 'Account has been banned' };
  }

  // Successful login — clear any failed attempt records
  await clearLoginAttempts(kv, email);

  user.lastLoginAt = new Date();
  await saveUsers(kv, users);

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
  const users = await getUsers(kv);
  const passwords = await getPasswords(kv);

  const user = users.find(u => u.id === userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  const storedPassword = passwords[user.email.toLowerCase()];
  const verification = await verifyPassword(currentPassword, storedPassword);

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
  passwords[user.email.toLowerCase()] = await hashPassword(newPassword);
  await savePasswords(kv, passwords);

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
  const users = await getUsers(kv);
  let filteredUsers = [...users];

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

export async function getUserById(kv: KVNamespace, userId: string): Promise<User | null> {
  const users = await getUsers(kv);
  return users.find(u => u.id === userId) || null;
}

export async function updateUser(
  kv: KVNamespace,
  userId: string,
  updates: Partial<Pick<User, 'displayName' | 'email' | 'role' | 'status'>>
): Promise<{ success: boolean; user?: User; error?: string }> {
  const users = await getUsers(kv);
  const userIndex = users.findIndex(u => u.id === userId);

  if (userIndex === -1) {
    return { success: false, error: 'User not found' };
  }

  users[userIndex] = {
    ...users[userIndex],
    ...updates,
  };

  await saveUsers(kv, users);

  return { success: true, user: users[userIndex] };
}

export async function suspendUser(
  kv: KVNamespace,
  userId: string,
  reason: string,
  adminId: string
): Promise<{ success: boolean; error?: string }> {
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);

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

  await saveUsers(kv, users);

  return { success: true };
}

export async function unsuspendUser(
  kv: KVNamespace,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  user.status = 'active';
  user.suspendedAt = undefined;
  user.suspendedReason = undefined;
  user.suspendedBy = undefined;

  await saveUsers(kv, users);

  return { success: true };
}

export async function banUser(
  kv: KVNamespace,
  userId: string,
  reason: string,
  adminId: string
): Promise<{ success: boolean; error?: string }> {
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);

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

  await saveUsers(kv, users);

  return { success: true };
}

export async function deleteUser(
  kv: KVNamespace,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  const users = await getUsers(kv);
  const passwords = await getPasswords(kv);
  const userIndex = users.findIndex(u => u.id === userId);

  if (userIndex === -1) {
    return { success: false, error: 'User not found' };
  }

  const user = users[userIndex];

  if (user.role === 'superadmin') {
    return { success: false, error: 'Cannot delete superadmin' };
  }

  users.splice(userIndex, 1);
  delete passwords[user.email.toLowerCase()];

  await saveUsers(kv, users);
  await savePasswords(kv, passwords);

  return { success: true };
}

export async function changeUserRole(
  kv: KVNamespace,
  userId: string,
  newRole: UserRole,
  adminId: string
): Promise<{ success: boolean; error?: string }> {
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);
  const admin = users.find(u => u.id === adminId);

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

  await saveUsers(kv, users);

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
  const users = await getUsers(kv);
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
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);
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
    await saveUsers(kv, users);
    return { success: true, alreadyCompleted: true };
  }

  // First time completing this level - award points
  user.completedLevelIds.push(levelCompleted);
  user.totalScore += pointsEarned;
  user.totalAttempts += 1;

  user.levelsCompleted = user.completedLevelIds.length;

  if (!user.bestTime || timeSpent < user.bestTime) {
    user.bestTime = timeSpent;
  }

  await saveUsers(kv, users);
  return { success: true, alreadyCompleted: false };
}

// -----------------------------------------------------------------------------
// Reset Functions (Admin)
// -----------------------------------------------------------------------------

/**
 * Reset all stats for all users (scores, attempts, levels completed)
 */
export async function resetAllUserStats(kv: KVNamespace): Promise<{ success: boolean; usersReset: number }> {
  const users = await getUsers(kv);

  let usersReset = 0;
  for (const user of users) {
    user.totalScore = 0;
    user.levelsCompleted = 0;
    user.completedLevelIds = [];
    user.totalAttempts = 0;
    user.bestTime = undefined;
    usersReset++;
  }

  await saveUsers(kv, users);

  return { success: true, usersReset };
}

/**
 * Reset stats for a specific user
 */
export async function resetUserStats(
  kv: KVNamespace,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  user.totalScore = 0;
  user.levelsCompleted = 0;
  user.completedLevelIds = [];
  user.totalAttempts = 0;
  user.bestTime = undefined;

  await saveUsers(kv, users);

  return { success: true };
}

// -----------------------------------------------------------------------------
// Activity Tracking
// -----------------------------------------------------------------------------

/**
 * Update user's last active timestamp.
 * Called on user activity (chat messages, score submissions).
 */
export async function updateUserActivity(
  kv: KVNamespace,
  userId: string
): Promise<void> {
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);

  if (user) {
    user.lastActiveAt = new Date();
    await saveUsers(kv, users);
  }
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
  const users = await getUsers(kv);
  const user = users.find(u => u.id === userId);

  if (!user) return;

  const now = Date.now();
  const lastActive = user.lastActiveAt ? new Date(user.lastActiveAt).getTime() : 0;

  // Skip write if updated within the throttle window
  if (now - lastActive < ACTIVITY_THROTTLE_MS) {
    return;
  }

  user.lastActiveAt = new Date();
  await saveUsers(kv, users);
}
