// =============================================================================
// Level Timer
// =============================================================================
// Measures solve time on the server, so the time bonus can't be claimed by
// the client. The clock starts with the first chat message on a level.
// =============================================================================

import type { KVNamespace } from '@/lib/cloudflare';
import type { User } from '@/types/auth';

const TIMER_TTL_SECONDS = 90 * 24 * 60 * 60;

function timerKey(userId: string, levelId: number): string {
  return `ctf:level-start:${userId}:${levelId}`;
}

async function readStart(kv: KVNamespace, user: User, levelId: number): Promise<number | null> {
  const start = Number(await kv.get(timerKey(user.id, levelId)));
  // Ignore timers from before an admin reset this player's stats.
  return start > (user.statsResetAt ?? 0) ? start : null;
}

/** Start the clock for this level unless it is already running. */
export async function startLevelTimer(kv: KVNamespace, user: User, levelId: number): Promise<void> {
  if ((await readStart(kv, user, levelId)) !== null) return;
  await kv.put(timerKey(user.id, levelId), String(Date.now()), {
    expirationTtl: TIMER_TTL_SECONDS,
  });
}

/**
 * Seconds spent on the level so far. Without a chat message, the clock runs
 * from when the player could first have started: their last completion, a
 * stats reset, or sign-up.
 */
export async function getElapsedSeconds(
  kv: KVNamespace,
  user: User,
  levelId: number
): Promise<number> {
  const start =
    (await readStart(kv, user, levelId)) ??
    Math.max(user.lastCompletionAt ?? 0, user.statsResetAt ?? 0, user.createdAt.getTime());
  return Math.max(0, Math.floor((Date.now() - start) / 1000));
}
