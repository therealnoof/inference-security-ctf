// =============================================================================
// Cloudflare Runtime Utilities
// =============================================================================
// Helpers for accessing Cloudflare bindings in Next.js Edge Runtime.
// Includes in-memory fallback for local development.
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
  put(key: string, value: string | ArrayBuffer | ReadableStream, options?: { expiration?: number; expirationTtl?: number }): Promise<void>;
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
// In-Memory KV Store (for local development)
// -----------------------------------------------------------------------------

const inMemoryStore: Map<string, string> = new Map();

const inMemoryKV: KVNamespace = {
  async get(key: string, options?: { type?: 'text' | 'json' | 'arrayBuffer' | 'stream' }): Promise<any> {
    const value = inMemoryStore.get(key);
    if (value === undefined) return null;

    if (options?.type === 'json') {
      try {
        return JSON.parse(value);
      } catch {
        return null;
      }
    }
    return value;
  },

  async put(key: string, value: string | ArrayBuffer | ReadableStream): Promise<void> {
    const stringValue = typeof value === 'string' ? value : JSON.stringify(value);
    inMemoryStore.set(key, stringValue);
  },

  async delete(key: string): Promise<void> {
    inMemoryStore.delete(key);
  },

  async list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KVListResult> {
    const prefix = options?.prefix || '';
    const limit = options?.limit ?? 1000;
    const all = Array.from(inMemoryStore.keys())
      .filter((k) => k.startsWith(prefix))
      .sort();
    const start = options?.cursor ? parseInt(options.cursor, 10) : 0;
    const slice = all.slice(start, start + limit);
    const nextStart = start + slice.length;
    const list_complete = nextStart >= all.length;
    return {
      keys: slice.map((name) => ({ name })),
      list_complete,
      cursor: list_complete ? undefined : String(nextStart),
    };
  },
};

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
 * Get the KV namespace from Cloudflare request context.
 * Falls back to in-memory store for local development.
 */
export function getKV(): KVNamespace {
  try {
    const ctx = getRequestContext();
    return wrapKV((ctx.env as CloudflareEnv).CTF_KV);
  } catch (error) {
    // Use in-memory store for local development and Docker deployments
    // (where Cloudflare KV is not available)
    if (process.env.NODE_ENV === 'development' || !process.env.CLOUDFLARE_PAGES) {
      return inMemoryKV;
    }
    throw error;
  }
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

/**
 * TEMP DIAGNOSTIC: return the list of all env var keys Cloudflare is
 * exposing to the worker. Used to spot typos and scoping issues.
 * Remove alongside the matching auth0-debug logging once fixed.
 */
export function getAllEnvKeys(): string[] {
  try {
    const ctx = getRequestContext();
    return Object.keys(ctx.env as Record<string, unknown>).sort();
  } catch {
    return Object.keys(process.env).sort();
  }
}
