// =============================================================================
// Login API Route for Edge Runtime
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from "next/server";
import { loginWithCredentials } from "@/lib/auth-service";
import { getKV } from "@/lib/cloudflare";
import { createToken } from "@/lib/jwt";
import { checkRateLimit, tooManyRequestsResponse, getClientIp } from "@/lib/rate-limit";

export async function POST(request: NextRequest) {
  try {
    const kv = getKV();

    // Rate limit by client IP — complements the per-email lockout in
    // auth-service. Stops attackers from rotating emails to evade lockout.
    const ip = getClientIp(request);
    const ipLimit = await checkRateLimit(kv, {
      identifier: `login:ip:${ip}`,
      limit: 10,
      windowSeconds: 60,
    });
    if (!ipLimit.allowed) {
      return tooManyRequestsResponse(ipLimit);
    }

    const body = await request.json();
    const { email, password } = body;

    if (!email || !password) {
      return NextResponse.json(
        { error: 'Email and password are required' },
        { status: 400 }
      );
    }

    const result = await loginWithCredentials(kv, email, password);

    if (!result.success || !result.user) {
      return NextResponse.json(
        { error: result.error || 'Invalid credentials' },
        { status: 401 }
      );
    }

    const token = await createToken(result.user);

    const response = NextResponse.json({
      success: true,
      user: {
        id: result.user.id,
        email: result.user.email,
        name: result.user.displayName,
        role: result.user.role,
      },
    });

    response.cookies.set('auth-token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60, // 7 days
      path: '/',
    });

    return response;
  } catch (error) {
    console.error('Login error:', error);
    return NextResponse.json(
      { error: 'Login failed' },
      { status: 500 }
    );
  }
}
