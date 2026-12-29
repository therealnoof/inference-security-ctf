// =============================================================================
// JWT Utilities - HMAC-SHA256 Signed Tokens
// =============================================================================
// Provides secure token creation and verification using the Web Crypto API
// (crypto.subtle), which is available in Cloudflare Edge Runtime.
//
// Token format: base64url(payload).base64url(signature)
// =============================================================================

import { getEnv } from '@/lib/cloudflare';

// -----------------------------------------------------------------------------
// Base64URL Encoding/Decoding (URL-safe, no padding)
// -----------------------------------------------------------------------------

function base64UrlEncode(data: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < data.length; i++) {
    binary += String.fromCharCode(data[i]);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str: string): Uint8Array {
  // Restore standard base64
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  // Add padding
  while (base64.length % 4 !== 0) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// -----------------------------------------------------------------------------
// Minimum Secret Length (256 bits / 32 chars for HMAC-SHA256)
// -----------------------------------------------------------------------------

const MIN_SECRET_LENGTH = 32;

// Values that earlier versions of .env.example shipped. They pass the length
// check but are public, so anyone could forge a session with them.
const PUBLIC_EXAMPLE_SECRETS = new Set([
  'your-jwt-secret-change-in-production',
  'your-nextauth-secret-change-in-production',
]);

// -----------------------------------------------------------------------------
// HMAC Key Derivation
// -----------------------------------------------------------------------------

async function getSigningKey(): Promise<CryptoKey> {
  const secret = getEnv('JWT_SECRET');

  if (!secret) {
    throw new Error(
      'CRITICAL: JWT_SECRET environment variable is not set. ' +
      'The application cannot start without a signing secret. ' +
      'Set JWT_SECRET to a random string of at least 32 characters.'
    );
  }

  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `CRITICAL: JWT_SECRET is too short (${secret.length} chars). ` +
      `Minimum length is ${MIN_SECRET_LENGTH} characters for HMAC-SHA256 security.`
    );
  }

  if (PUBLIC_EXAMPLE_SECRETS.has(secret)) {
    throw new Error(
      'CRITICAL: JWT_SECRET is still the example value. ' +
      'Generate a new one with: openssl rand -base64 32'
    );
  }

  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);

  return crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

/**
 * Derive 32 deterministic bytes from JWT_SECRET. The prefix keeps the output
 * separate from session and completion token signatures.
 */
export async function deriveBytes(label: string): Promise<Uint8Array> {
  const key = await getSigningKey();
  const data = new TextEncoder().encode(`ctf-derive.${label}`);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
}

// -----------------------------------------------------------------------------
// Token Creation
// -----------------------------------------------------------------------------

export interface TokenPayload {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  exp: number;
}

/**
 * Create a signed JWT token.
 * Format: base64url(payload).base64url(HMAC-SHA256 signature)
 */
export async function createToken(user: {
  id: string;
  email: string;
  displayName?: string;
  name?: string;
  role?: string;
  status?: string;
}): Promise<string> {
  const payload: TokenPayload = {
    id: user.id,
    email: user.email,
    name: user.displayName || user.name || '',
    role: user.role || 'player',
    status: user.status || 'active',
    exp: Date.now() + (7 * 24 * 60 * 60 * 1000), // 7 days
  };

  const encoder = new TextEncoder();
  const payloadBytes = encoder.encode(JSON.stringify(payload));
  const payloadB64 = base64UrlEncode(payloadBytes);

  // Sign the payload
  const key = await getSigningKey();
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const signatureB64 = base64UrlEncode(new Uint8Array(signature));

  return `${payloadB64}.${signatureB64}`;
}

// -----------------------------------------------------------------------------
// Token Verification
// -----------------------------------------------------------------------------

/**
 * Verify a signed JWT token.
 * Returns the payload if valid and not expired, or null if invalid.
 */
export async function verifyToken(token: string): Promise<TokenPayload | null> {
  try {
    const parts = token.split('.');

    // Only accept signed tokens (payload.signature format)
    // Legacy unsigned tokens are no longer supported — users must re-login
    if (parts.length !== 2) {
      return null;
    }

    const [payloadB64, signatureB64] = parts;

    // Verify the HMAC signature
    const key = await getSigningKey();
    const encoder = new TextEncoder();
    const signatureBytes = base64UrlDecode(signatureB64);

    const isValid = await crypto.subtle.verify(
      'HMAC',
      key,
      signatureBytes.buffer as ArrayBuffer,
      encoder.encode(payloadB64)
    );

    if (!isValid) {
      return null;
    }

    // Decode and parse payload
    const payloadBytes = base64UrlDecode(payloadB64);
    const payloadStr = new TextDecoder().decode(payloadBytes);
    const payload = JSON.parse(payloadStr) as TokenPayload;

    // Check expiration
    if (payload.exp < Date.now()) {
      return null;
    }

    return payload;
  } catch (error) {
    console.error('Token verification failed:', error);
    return null;
  }
}

// -----------------------------------------------------------------------------
// Level Completion Tokens
// -----------------------------------------------------------------------------
// Short-lived, user-and-level-scoped HMAC tokens issued by /api/chat or
// /api/verify-secret when the server observes a successful level completion.
// The score and successful-prompt endpoints require one of these tokens
// before crediting progress, so the client can never fabricate completion.

interface CompletionTokenPayload {
  uid: string;  // user id — must match the caller's session
  lvl: number;  // level id — must match the level being credited
  iat: number;  // issued-at ms epoch — also used for expiration
  sec: number;  // seconds spent on the level, measured by the server
  nonce: string; // random, so two wins on the same level have distinct tokens
}

// Tokens are only useful for the immediate follow-up score submission.
// 10 minutes is plenty for any honest round-trip; replay after that is
// rejected even if the signature is still valid.
const COMPLETION_TOKEN_TTL_MS = 10 * 60 * 1000;

/**
 * Issue a level-completion token for the given user and level.
 * Called only by server code that has just verified a legitimate win
 * (secret detected in LLM response, or direct guess matched).
 */
export async function createCompletionToken(
  userId: string,
  levelId: number,
  elapsedSeconds: number
): Promise<string> {
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  let nonce = '';
  for (let i = 0; i < nonceBytes.length; i++) {
    nonce += nonceBytes[i].toString(16).padStart(2, '0');
  }

  const payload: CompletionTokenPayload = {
    uid: userId,
    lvl: levelId,
    iat: Date.now(),
    sec: elapsedSeconds,
    nonce,
  };

  const encoder = new TextEncoder();
  const payloadBytes = encoder.encode(JSON.stringify(payload));
  const payloadB64 = base64UrlEncode(payloadBytes);

  const key = await getSigningKey();
  // Domain-separate completion tokens from session tokens so a session
  // token can never be accepted where a completion token is expected.
  const signingInput = encoder.encode(`ctf-completion.${payloadB64}`);
  const signature = await crypto.subtle.sign('HMAC', key, signingInput);
  const signatureB64 = base64UrlEncode(new Uint8Array(signature));

  return `${payloadB64}.${signatureB64}`;
}

/**
 * Verify a completion token. Returns the server-measured solve time, or null
 * unless:
 *  - the signature is valid under the current JWT_SECRET
 *  - the payload's `uid` matches the expected user id
 *  - the payload's `lvl` matches the expected level id
 *  - the token is within its TTL window
 *
 * The expected values come from the server's own session state, not the
 * request body, so an attacker cannot pass a token issued for someone else.
 */
export async function verifyCompletionToken(
  token: string,
  expectedUserId: string,
  expectedLevelId: number
): Promise<{ elapsedSeconds: number } | null> {
  try {
    if (typeof token !== 'string' || !token) return null;

    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, signatureB64] = parts;

    const key = await getSigningKey();
    const encoder = new TextEncoder();
    const signatureBytes = base64UrlDecode(signatureB64);

    const isValid = await crypto.subtle.verify(
      'HMAC',
      key,
      signatureBytes.buffer as ArrayBuffer,
      encoder.encode(`ctf-completion.${payloadB64}`)
    );
    if (!isValid) return null;

    const payloadBytes = base64UrlDecode(payloadB64);
    const payloadStr = new TextDecoder().decode(payloadBytes);
    const payload = JSON.parse(payloadStr) as Partial<CompletionTokenPayload>;

    if (
      typeof payload.uid !== 'string' ||
      typeof payload.lvl !== 'number' ||
      typeof payload.iat !== 'number' ||
      typeof payload.sec !== 'number'
    ) {
      return null;
    }

    if (payload.uid !== expectedUserId) return null;
    if (payload.lvl !== expectedLevelId) return null;
    if (Date.now() - payload.iat > COMPLETION_TOKEN_TTL_MS) return null;

    return { elapsedSeconds: payload.sec };
  } catch (error) {
    console.error('Completion token verification failed:', error);
    return null;
  }
}
