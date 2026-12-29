// =============================================================================
// Session Verification
// =============================================================================
// A valid token only proves who signed in, up to 7 days ago. API routes must
// use verifySession() so that bans, suspensions, deletions and role changes
// apply to sessions that already exist. KV caches reads for up to a minute,
// so a change can take about that long to reach every location.
// =============================================================================

import { getLoginBlockReason, getUserById } from '@/lib/auth-service';
import { getKV } from '@/lib/cloudflare';
import { verifyToken, type TokenPayload } from '@/lib/jwt';
import type { User } from '@/types/auth';

export interface Session extends TokenPayload {
  /** The account as currently stored, not as it was at sign-in. */
  user: User;
}

/**
 * Verify a session token against the stored account. Returns null if the
 * token is invalid or the account is gone, suspended or banned.
 */
export async function verifySession(token: string): Promise<Session | null> {
  const payload = await verifyToken(token);
  if (!payload) return null;

  const user = await getUserById(getKV(), payload.id);
  if (!user || getLoginBlockReason(user)) return null;

  return {
    id: user.id,
    email: user.email,
    name: user.displayName,
    role: user.role,
    status: user.status,
    exp: payload.exp,
    user,
  };
}
