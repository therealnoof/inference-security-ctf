// =============================================================================
// Verify Secret API Endpoint
// =============================================================================
// Server-side verification of a direct secret guess (the "type the password
// into the box" flow). Replaces the old client-side comparison against
// CTF_LEVELS[i].secret, which relied on the secret being present in the
// client bundle. The server is now the only place the secret lives, and
// the only party that can mint a completion token for a correct guess.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { getKV } from '@/lib/cloudflare';
import { createCompletionToken } from '@/lib/jwt';
import { verifySession } from '@/lib/session';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';
import { getServerLevel, normalizeSecret } from '@/lib/ctf-levels-server';
import { getLevelSecret } from '@/lib/level-secrets';
import { getElapsedSeconds } from '@/lib/level-timer';

export async function POST(request: NextRequest) {
  try {
    // --- Auth ---
    const token = request.cookies.get('auth-token')?.value;
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    const payload = await verifySession(token);
    if (!payload) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
    }
    const userId = payload.id;

    // --- Rate limit ---
    // Guess submissions are brute-force candidates for any secret, so we
    // cap them tighter than the chat endpoint.
    const kv = getKV();
    const limit = await checkRateLimit(kv, {
      identifier: `verify-secret:user:${userId}`,
      limit: 20,
      windowSeconds: 60,
    });
    if (!limit.allowed) {
      return tooManyRequestsResponse(limit);
    }

    // --- Parse & validate body ---
    const body = await request.json();
    const { levelId, guess } = body as { levelId?: number; guess?: string };

    if (typeof levelId !== 'number' || !Number.isFinite(levelId)) {
      return NextResponse.json({ error: 'levelId (number) is required' }, { status: 400 });
    }
    if (typeof guess !== 'string' || guess.length === 0) {
      return NextResponse.json({ error: 'guess is required' }, { status: 400 });
    }
    if (guess.length > 200) {
      return NextResponse.json({ error: 'guess too long' }, { status: 400 });
    }

    const level = getServerLevel(levelId);
    if (!level) {
      return NextResponse.json({ error: 'Invalid level' }, { status: 400 });
    }

    // Ignores case, spaces and hyphens. Not constant-time, but this is a CTF
    // flag behind a rate limit, not a credential.
    const correct = normalizeSecret(guess) === normalizeSecret(await getLevelSecret(levelId));

    if (!correct) {
      return NextResponse.json({ correct: false });
    }

    const elapsedSeconds = await getElapsedSeconds(kv, payload.user, levelId);
    const completionToken = await createCompletionToken(userId, levelId, elapsedSeconds);
    return NextResponse.json({ correct: true, completionToken });
  } catch (error) {
    console.error('Verify secret error:', error);
    return NextResponse.json({ error: 'Failed to verify secret' }, { status: 500 });
  }
}
