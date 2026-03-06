// =============================================================================
// Leaderboard API Route
// =============================================================================
// Public endpoint to fetch leaderboard data with optional time filtering.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from "next/server";
import { getLeaderboard } from "@/lib/auth-service";
import { getKV } from "@/lib/cloudflare";

/**
 * Generate an opaque display ID from a user ID using SHA-256.
 * Returns 8 hex chars — deterministic, non-reversible, collision-resistant.
 * Replaces the old `user.id.slice(-8)` which leaked creation timestamps.
 */
async function generateVisibleId(userId: string): Promise<string> {
  const data = new TextEncoder().encode(userId);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = new Uint8Array(hashBuffer);
  let hex = '';
  for (let i = 0; i < 4; i++) {
    hex += hashArray[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const limit = parseInt(searchParams.get('limit') || '100');
  const timeframe = searchParams.get('timeframe') as 'all' | 'weekly' | 'daily' || 'all';

  try {
    const kv = getKV();
    const leaderboard = await getLeaderboard(kv, { limit, timeframe });

    // Map to leaderboard format with opaque IDs
    const data = await Promise.all(
      leaderboard.map(async (user, index) => ({
        rank: index + 1,
        visibleId: await generateVisibleId(user.id),
        displayName: user.displayName,
        totalScore: user.totalScore,
        levelsCompleted: user.levelsCompleted,
        bestTime: user.bestTime,
      }))
    );

    return NextResponse.json(data);
  } catch (error) {
    console.error('Error fetching leaderboard:', error);
    return NextResponse.json(
      { error: "Failed to fetch leaderboard" },
      { status: 500 }
    );
  }
}
