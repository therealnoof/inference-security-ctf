// =============================================================================
// Successful Prompt — write endpoint
// =============================================================================
// Called by the client when a user's input successfully extracts a level
// secret. The server re-derives the user identity from the auth cookie so
// clients cannot attribute prompts to other users.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { getKV } from '@/lib/cloudflare';
import { verifyCompletionToken } from '@/lib/jwt';
import { verifySession } from '@/lib/session';
import { writeSuccessfulPrompt } from '@/lib/successful-prompts';
import { getServerLevel } from '@/lib/ctf-levels-server';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';

// Bound the stored prompt/response to keep KV values reasonable.
const MAX_PROMPT_CHARS = 8_000;
const MAX_RESPONSE_CHARS = 16_000;

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('auth-token')?.value;
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    const payload = await verifySession(token);
    if (!payload) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
    }

    // Rate limit per user — winning prompts arrive at most a few times per
    // minute under normal play, so 10/min is a generous safety net against
    // KV-fill abuse. Dedupe (below) provides the deeper guarantee.
    const kv = getKV();
    const limit = await checkRateLimit(kv, {
      identifier: `successful-prompt:user:${payload.id}`,
      limit: 10,
      windowSeconds: 60,
    });
    if (!limit.allowed) {
      return tooManyRequestsResponse(limit);
    }

    const body = await request.json();
    const { levelId, prompt, response, completionToken } = body as {
      levelId?: number;
      prompt?: string;
      response?: string;
      completionToken?: string;
    };

    if (typeof levelId !== 'number' || typeof prompt !== 'string' || prompt.length === 0) {
      return NextResponse.json(
        { error: 'levelId and prompt are required' },
        { status: 400 }
      );
    }
    if (typeof completionToken !== 'string' || !completionToken) {
      return NextResponse.json(
        { error: 'completionToken is required' },
        { status: 400 }
      );
    }

    // Only accept prompts tied to a server-issued completion token for
    // this user+level, so the audit log cannot be filled with fabricated
    // "winning" prompts by malicious clients.
    const tokenOk = await verifyCompletionToken(completionToken, payload.id, levelId);
    if (!tokenOk) {
      return NextResponse.json(
        { error: 'Invalid or expired completion token' },
        { status: 403 }
      );
    }

    const level = getServerLevel(levelId);
    if (!level) {
      return NextResponse.json({ error: 'Invalid level' }, { status: 400 });
    }

    const entry = await writeSuccessfulPrompt(kv, {
      userId: payload.id,
      userEmail: payload.email,
      levelId,
      levelTitle: level.name,
      prompt: prompt.slice(0, MAX_PROMPT_CHARS),
      response: typeof response === 'string' ? response.slice(0, MAX_RESPONSE_CHARS) : undefined,
    });

    if (!entry) {
      // Already logged for this user+level — silently no-op so the client
      // doesn't see this as an error.
      return NextResponse.json({ success: true, deduped: true });
    }

    return NextResponse.json({ success: true, id: entry.id });
  } catch (error) {
    console.error('Failed to record successful prompt:', error);
    return NextResponse.json({ error: 'Failed to record prompt' }, { status: 500 });
  }
}
