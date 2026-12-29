// =============================================================================
// Cloudflare Runtime Utilities
// =============================================================================
// Helpers for accessing Cloudflare bindings in Next.js Edge Runtime.
// In local development the bindings come from wrangler.dev.toml.
// =============================================================================

import { getRequestContext } from '@cloudflare/next-on-pages';

// KV Namespace type
export interface KVListResult {
  keys: Array<{ name: string; expiration?: number; metadata?: unknown }>;
  list_complete: boolean;
  cursor?: string;
}

export interface KVNamespace {
  get(key: string, options?: { type?: 'text' | 'json' | 'arrayBuffer' | 'stream' }): Promise<any>;
  put(key: string, value: string | ArrayBuffer | ReadableStream, options?: { expiration?: number; expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KVListResult>;
}

// Cloudflare environment bindings
export interface CloudflareEnv {
  CTF_KV: KVNamespace;
  // Auth0 environment variables
  AUTH0_CLIENT_ID?: string;
  AUTH0_CLIENT_SECRET?: string;
  AUTH0_ISSUER?: string;
  NEXTAUTH_URL?: string;
  NEXT_PUBLIC_AUTH_PROVIDER?: string;
  // Admin credentials
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  // Allow any other env vars
  [key: string]: any;
}

// -----------------------------------------------------------------------------
// KV Access
// -----------------------------------------------------------------------------

const KV_MIN_TTL = 60;

/**
 * Wrap a KV namespace to enforce minimum expirationTtl of 60 seconds.
 * Works around the deprecated @cloudflare/next-on-pages adapter injecting
 * TTL values below Cloudflare's minimum (e.g. 30s), causing KV PUT failures.
 */
function wrapKV(kv: KVNamespace): KVNamespace {
  return {
    get: kv.get.bind(kv),
    put(key, value, options?) {
      const fixedOptions = options ? { ...options } : undefined;
      if (fixedOptions?.expirationTtl !== undefined && fixedOptions.expirationTtl < KV_MIN_TTL) {
        fixedOptions.expirationTtl = KV_MIN_TTL;
      }
      return kv.put(key, value, fixedOptions);
    },
    delete: kv.delete.bind(kv),
    list: kv.list.bind(kv),
  };
}

/**
 * Get the KV namespace from the Cloudflare request context. Throws if the
 * CTF_KV binding is missing rather than running on storage that would vanish.
 */
export function getKV(): KVNamespace {
  const kv = (getRequestContext().env as CloudflareEnv).CTF_KV;
  if (!kv) throw new Error('CTF_KV binding is not configured');
  return wrapKV(kv);
}

/**
 * Get environment variable from Cloudflare context or process.env.
 * Cloudflare Pages exposes env vars through request context, not process.env.
 */
export function getEnv(key: string): string {
  try {
    const ctx = getRequestContext();
    const value = (ctx.env as CloudflareEnv)[key];
    if (value !== undefined) {
      return String(value);
    }
  } catch {
    // Not in Cloudflare context, fall through to process.env
  }
  return process.env[key] || '';
}
