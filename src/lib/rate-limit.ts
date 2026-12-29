// =============================================================================
// Rate Limiting — KV-backed fixed-window counter
// =============================================================================
// Edge-runtime-safe rate limiter for Cloudflare Pages. Uses a fixed-window
// counter stored in KV (one key per identifier × window). Race-tolerant:
// concurrent requests in the same window may both increment from N → N+1
// instead of N → N+2, so the effective limit is approximate but never wildly
// over. Acceptable for soft-protection against bursts and cost amplification.
//
// KV minimum TTL is 60s, so windowSeconds < 60 is silently rounded up.
// =============================================================================

import { NextRequest, NextResponse } from 'next/server';
import type { KVNamespace } from './cloudflare';

export interface RateLimitOptions {
  /** Stable identifier — combine the route name with the actor (userId or IP). */
  identifier: string;
  /** Maximum requests allowed within the window. */
  limit: number;
  /** Window length in seconds. Floored to KV's 60s minimum. */
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Epoch milliseconds at which the current window rolls over. */
  resetAt: number;
}

const KV_MIN_WINDOW = 60;

/**
 * Check and increment a rate limit counter.
 * Best-effort: KV failures fail OPEN (request is allowed) so KV outages
 * never take the platform down. Errors are logged for monitoring.
 */
export async function checkRateLimit(
  kv: KVNamespace,
  options: RateLimitOptions
): Promise<RateLimitResult> {
  const windowSeconds = Math.max(KV_MIN_WINDOW, options.windowSeconds);
  const windowMs = windowSeconds * 1000;
  const window = Math.floor(Date.now() / windowMs);
  const key = `ctf:ratelimit:${options.identifier}:${window}`;
  const resetAt = (window + 1) * windowMs;

  let count = 0;
  try {
    const raw = await kv.get(key);
    if (raw) {
      const parsed = parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed >= 0) count = parsed;
    }
  } catch (error) {
    console.error('[rate-limit] KV read failed, failing open:', error);
    return { allowed: true, limit: options.limit, remaining: options.limit, resetAt };
  }

  if (count >= options.limit) {
    return { allowed: false, limit: options.limit, remaining: 0, resetAt };
  }

  // Increment best-effort. Auto-cleanup via TTL.
  try {
    await kv.put(key, String(count + 1), { expirationTtl: windowSeconds + 60 });
  } catch (error) {
    console.error('[rate-limit] KV write failed, allowing request:', error);
  }

  return {
    allowed: true,
    limit: options.limit,
    remaining: Math.max(0, options.limit - count - 1),
    resetAt,
  };
}

/**
 * Standard rate-limit response headers (compatible with Cloudflare's
 * own rate-limit headers and most client libraries).
 */
export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(result.resetAt / 1000)),
  };
}

/**
 * Build a 429 response for a blocked request, including Retry-After.
 */
export function tooManyRequestsResponse(result: RateLimitResult): NextResponse {
  const retryAfterSec = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
  return NextResponse.json(
    {
      error: 'Too many requests',
      retryAfterSeconds: retryAfterSec,
      resetAt: new Date(result.resetAt).toISOString(),
    },
    {
      status: 429,
      headers: {
        ...rateLimitHeaders(result),
        'Retry-After': String(retryAfterSec),
      },
    }
  );
}

/**
 * Per-IP throttle for password logins. Every route that calls
 * loginWithCredentials must go through this, and they all share one bucket,
 * so switching endpoints doesn't buy extra attempts. Complements the
 * per-email lockout by stopping attackers from rotating emails.
 */
export function checkLoginRateLimit(
  kv: KVNamespace,
  request: NextRequest
): Promise<RateLimitResult> {
  return checkRateLimit(kv, {
    identifier: `login:ip:${getClientIp(request)}`,
    limit: 10,
    windowSeconds: 60,
  });
}

/**
 * Extract the client IP from a request, preferring Cloudflare's
 * cf-connecting-ip header. Falls back to x-forwarded-for and finally
 * to a stable bucket so unauthenticated rate limits still apply.
 */
export function getClientIp(request: NextRequest): string {
  const cf = request.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  const real = request.headers.get('x-real-ip');
  if (real) return real.trim();
  return 'unknown';
}
