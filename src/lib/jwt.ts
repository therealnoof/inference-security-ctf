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
// HMAC Key Derivation
// -----------------------------------------------------------------------------

async function getSigningKey(): Promise<CryptoKey> {
  const secret = getEnv('JWT_SECRET') || 'your-secret-key-change-in-production';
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

    // Support legacy unsigned tokens during migration (base64-only, no dot separator)
    // These will be phased out as users re-login and get new signed tokens
    if (parts.length === 1) {
      try {
        const payload = JSON.parse(atob(token));
        if (payload.exp < Date.now()) {
          return null;
        }
        // Return the payload but log a warning
        console.warn('Legacy unsigned token used — user should re-login for signed token');
        return payload as TokenPayload;
      } catch {
        return null;
      }
    }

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
  } catch {
    return null;
  }
}
