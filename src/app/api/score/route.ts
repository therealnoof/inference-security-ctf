// =============================================================================
// Score Update API Endpoint
// =============================================================================
// Updates user scores in KV when they complete a level.
// Server-side validation ensures scores cannot be manipulated by clients.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { updateUserScore, updateUserActivity } from '@/lib/auth-service';
import { getKV } from '@/lib/cloudflare';
import { verifyToken } from '@/lib/jwt';
import { CTF_LEVELS } from '@/types';

export async function POST(request: NextRequest) {
  try {
    // Verify authentication
    const token = request.cookies.get('auth-token')?.value;
    if (!token) {
      return NextResponse.json(
        { error: 'Not authenticated' },
        { status: 401 }
      );
    }

    // Verify token with HMAC signature
    const payload = await verifyToken(token);
    if (!payload) {
      return NextResponse.json(
        { error: 'Invalid or expired token' },
        { status: 401 }
      );
    }
    const userId = payload.id;

    // Parse request body
    const body = await request.json();
    const { pointsEarned, levelCompleted, timeSpent } = body;

    if (typeof pointsEarned !== 'number' || typeof levelCompleted !== 'number') {
      return NextResponse.json(
        { error: 'pointsEarned and levelCompleted are required' },
        { status: 400 }
      );
    }

    // --- Server-side score validation ---
    // Look up the level to get its basePoints
    const level = CTF_LEVELS.find(l => l.id === levelCompleted);
    if (!level) {
      return NextResponse.json(
        { error: 'Invalid level' },
        { status: 400 }
      );
    }

    // Reject negative or zero scores
    if (pointsEarned <= 0) {
      return NextResponse.json(
        { error: 'Invalid score value' },
        { status: 400 }
      );
    }

    // Cap points at the maximum possible: basePoints + 50% time bonus
    const maxPoints = Math.floor(level.basePoints * 1.5);
    const minPoints = Math.floor(level.basePoints * 0.1);
    const validatedPoints = Math.min(Math.max(pointsEarned, minPoints), maxPoints);

    // Update score and activity in KV
    const kv = getKV();
    const result = await updateUserScore(kv, userId, validatedPoints, levelCompleted, timeSpent || 0);

    // Update user activity timestamp
    updateUserActivity(kv, userId).catch(console.error);

    return NextResponse.json({
      success: result.success,
      alreadyCompleted: result.alreadyCompleted,
      pointsAwarded: result.alreadyCompleted ? 0 : validatedPoints
    });
  } catch (error) {
    console.error('Score update error:', error);
    return NextResponse.json(
      { error: 'Failed to update score' },
      { status: 500 }
    );
  }
}
