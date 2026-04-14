// =============================================================================
// Successful Prompts — storage + list helpers
// =============================================================================
// Records user inputs that extracted a level secret, keyed to the user.
// Stored as one KV key per entry so concurrent writers don't clobber each
// other (unlike the single-array ctf:audit-log pattern).
//
// Key layout:
//   ctf:prompt:{reverseTimestamp}-{random}
// Reverse timestamp ensures lexicographic list order returns NEWEST first,
// so paginated reads match the dashboard's expectations.
// =============================================================================

import type { KVNamespace } from './cloudflare';

export const PROMPT_KEY_PREFIX = 'ctf:prompt:';
export const PROMPT_DEDUPE_PREFIX = 'ctf:prompt-userlevel:';

// Large enough to hold Date.now() comfortably past year 2286.
const REVERSE_BASE = 1e15;

export interface SuccessfulPrompt {
  id: string;
  userId: string;
  userEmail: string;
  levelId: number;
  levelTitle: string;
  prompt: string;
  response?: string;
  timestamp: string; // ISO
}

export interface ListResult {
  entries: SuccessfulPrompt[];
  cursor?: string;
  list_complete: boolean;
}

function randomSuffix(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function buildKey(timestamp: number): string {
  const reversed = (REVERSE_BASE - timestamp).toString().padStart(15, '0');
  return `${PROMPT_KEY_PREFIX}${reversed}-${randomSuffix()}`;
}

/**
 * Persist a successful prompt for an authenticated user.
 *
 * Idempotent per (userId, levelId): the FIRST winning prompt is stored and
 * subsequent successes return null instead of writing again. This bounds KV
 * usage to ≤ users × levels and prevents a malicious client from spamming
 * the write endpoint to fill KV with garbage even if it slips past the
 * per-user rate limit.
 *
 * KV has no compare-and-set, so two concurrent first-time writes can race
 * and produce two entries. Acceptable: still bounded, still attributable.
 */
export async function writeSuccessfulPrompt(
  kv: KVNamespace,
  entry: Omit<SuccessfulPrompt, 'id' | 'timestamp'>
): Promise<SuccessfulPrompt | null> {
  const dedupeKey = `${PROMPT_DEDUPE_PREFIX}${entry.userId}:${entry.levelId}`;
  const existing = await kv.get(dedupeKey);
  if (existing) {
    return null;
  }

  const now = Date.now();
  const key = buildKey(now);
  const full: SuccessfulPrompt = {
    ...entry,
    id: key.slice(PROMPT_KEY_PREFIX.length),
    timestamp: new Date(now).toISOString(),
  };
  await kv.put(key, JSON.stringify(full));
  // Mark this user+level as recorded. No TTL — the point is permanent dedupe.
  await kv.put(dedupeKey, key);
  return full;
}

/**
 * List successful prompts newest-first with optional filters.
 *
 * KV has no native filtering, so `userId` / `levelId` are applied in-memory
 * after fetching each page's values. Pagination is driven by the KV cursor
 * so filtered results remain consistent across pages.
 */
export async function listSuccessfulPrompts(
  kv: KVNamespace,
  options?: {
    cursor?: string;
    limit?: number;
    userId?: string;
    levelId?: number;
  }
): Promise<ListResult> {
  const limit = Math.min(options?.limit ?? 50, 1000);
  const listResult = await kv.list({
    prefix: PROMPT_KEY_PREFIX,
    cursor: options?.cursor,
    limit,
  });

  const entries: SuccessfulPrompt[] = [];
  for (const { name } of listResult.keys) {
    const raw = await kv.get(name);
    if (!raw) continue;
    try {
      const parsed: SuccessfulPrompt = JSON.parse(raw);
      if (options?.userId && parsed.userId !== options.userId) continue;
      if (options?.levelId !== undefined && parsed.levelId !== options.levelId) continue;
      entries.push(parsed);
    } catch {
      // Skip malformed entries rather than failing the whole request.
    }
  }

  return {
    entries,
    cursor: listResult.cursor,
    list_complete: listResult.list_complete,
  };
}

/**
 * Drain all pages — used by the export endpoint. Caller is responsible for
 * applying a sensible hard cap if needed.
 */
export async function listAllSuccessfulPrompts(
  kv: KVNamespace,
  options?: { userId?: string; levelId?: number; hardCap?: number }
): Promise<SuccessfulPrompt[]> {
  const hardCap = options?.hardCap ?? 10000;
  const all: SuccessfulPrompt[] = [];
  let cursor: string | undefined;
  while (all.length < hardCap) {
    const page = await listSuccessfulPrompts(kv, {
      cursor,
      limit: 1000,
      userId: options?.userId,
      levelId: options?.levelId,
    });
    all.push(...page.entries);
    if (page.list_complete || !page.cursor) break;
    cursor = page.cursor;
  }
  return all;
}

/**
 * CSV serialization with RFC 4180 escaping AND formula-injection defusal.
 *
 * Excel/Sheets/LibreOffice treat any cell starting with =, +, -, @, tab,
 * or CR as a formula. Since prompt content is fully attacker-controlled,
 * we prefix such cells with a single quote so the spreadsheet renders
 * them as literal text instead of executing them. (DEFCON: do not skip.)
 */
export function toCsv(entries: SuccessfulPrompt[]): string {
  const headers = ['id', 'timestamp', 'userId', 'userEmail', 'levelId', 'levelTitle', 'prompt', 'response'];
  const escape = (value: unknown): string => {
    if (value === undefined || value === null) return '';
    let s = String(value);
    if (/^[=+\-@\t\r]/.test(s)) {
      s = "'" + s;
    }
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const rows = entries.map((e) =>
    [e.id, e.timestamp, e.userId, e.userEmail, e.levelId, e.levelTitle, e.prompt, e.response].map(escape).join(',')
  );
  return [headers.join(','), ...rows].join('\r\n');
}
