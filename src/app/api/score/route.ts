// =============================================================================
// Score Update API Endpoint
// =============================================================================
// Credits a level completion for the authenticated user. Requires a
// server-signed completion token from either /api/chat (when the LLM leaks
// the secret) or /api/verify-secret (direct guess), proving the user
// actually earned the level. The server computes the point value from the
// level's basePoints and the elapsed time the client reports — the client
// never gets to set pointsEarned directly.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { updateUserScore } from '@/lib/auth-service';
import { getKV } from '@/lib/cloudflare';
import { verifyToken, verifyCompletionToken } from '@/lib/jwt';
import { getServerLevel } from '@/lib/ctf-levels-server';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';

// Keep the time-bonus calculation close to the old client-side formula
// so the existing leaderboard math doesn't shift. Capped to the level's
// basePoints * 1.5 to preserve the prior maximum.
function computePoints(basePoints: number, timeSpentSeconds: number): number {
  const timeBonusFactor = Math.max(0, 1 - timeSpentSeconds / 600); // full bonus <0s, none at 10min
  const bonus = Math.floor(basePoints * 0.5 * timeBonusFactor);
  return basePoints + bonus;
}

export async function POST(request: NextRequest) {
  try {
    // --- Auth ---
    const token = request.cookies.get('auth-token')?.value;
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    const payload = await verifyToken(token);
    if (!payload) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
    }
    const userId = payload.id;

    // --- Rate limit ---
    const kv = getKV();
    const limit = await checkRateLimit(kv, {
      identifier: `score:user:${userId}`,
      limit: 20,
      windowSeconds: 60,
    });
    if (!limit.allowed) {
      return tooManyRequestsResponse(limit);
    }

    // --- Parse body ---
    const body = await request.json();
    const { levelCompleted, timeSpent, completionToken } = body as {
      levelCompleted?: number;
      timeSpent?: number;
      completionToken?: string;
    };

    if (typeof levelCompleted !== 'number') {
      return NextResponse.json({ error: 'levelCompleted is required' }, { status: 400 });
    }
    if (typeof completionToken !== 'string' || !completionToken) {
      return NextResponse.json({ error: 'completionToken is required' }, { status: 400 });
    }

    // --- Authoritative check: completion token must be a server-issued
    // proof for THIS user and THIS level. Rejects replay across users and
    // replay from old sessions. ---
    const tokenOk = await verifyCompletionToken(completionToken, userId, levelCompleted);
    if (!tokenOk) {
      return NextResponse.json(
        { error: 'Invalid or expired completion token' },
        { status: 403 }
      );
    }

    const level = getServerLevel(levelCompleted);
    if (!level) {
      return NextResponse.json({ error: 'Invalid level' }, { status: 400 });
    }

    // Server-computed points — client-supplied timeSpent is bounded, but
    // even extreme values only shift the bonus within the cap.
    const boundedTime = typeof timeSpent === 'number' && Number.isFinite(timeSpent)
      ? Math.max(0, Math.min(timeSpent, 86_400))
      : 0;
    const points = computePoints(level.basePoints, boundedTime);

    const result = await updateUserScore(kv, userId, points, levelCompleted, boundedTime);

    // A refused completion (e.g. previous level not recorded) must not look
    // like success, or the client unlocks the next level locally while the
    // server never credits it.
    if (!result.success) {
      return NextResponse.json(
        { error: result.error || 'Failed to record level completion' },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: result.success,
      alreadyCompleted: result.alreadyCompleted,
      pointsAwarded: result.alreadyCompleted ? 0 : points,
    });
  } catch (error) {
    console.error('Score update error:', error);
    return NextResponse.json({ error: 'Failed to update score' }, { status: 500 });
  }
}
