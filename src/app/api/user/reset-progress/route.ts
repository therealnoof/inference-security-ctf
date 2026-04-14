// =============================================================================
// User Reset Progress API Endpoint
// =============================================================================
// Allows users to reset their own game progress (scores, levels, attempts).
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { resetUserStats } from '@/lib/auth-service';
import { getKV } from '@/lib/cloudflare';
import { verifyToken } from '@/lib/jwt';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';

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

    // Per-user rate limit. Resetting progress is a rare action — 5/min is
    // far above any legitimate usage and stops abuse-spam against KV.
    const kv = getKV();
    const limit = await checkRateLimit(kv, {
      identifier: `reset-progress:user:${userId}`,
      limit: 5,
      windowSeconds: 60,
    });
    if (!limit.allowed) {
      return tooManyRequestsResponse(limit);
    }

    // Reset the user's own stats
    const result = await resetUserStats(kv, userId);

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || 'Failed to reset progress' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Your progress has been reset successfully'
    });
  } catch (error) {
    console.error('Reset progress error:', error);
    return NextResponse.json(
      { error: 'Failed to reset progress' },
      { status: 500 }
    );
  }
}
