// =============================================================================
// Guardrails API Proxy Route
// =============================================================================
// Proxies requests to CalypsoAI/F5 Guardrails. Used by the admin Test
// Connection button in the settings panel, and by any client code that
// wants an independent guardrails check. The level-6 in-chat enforcement
// path lives in /api/chat and calls callGuardrails() directly — this route
// stays for explicit client-driven calls.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { getKV } from '@/lib/cloudflare';
import { verifySession } from '@/lib/session';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';
import { callGuardrails } from '@/lib/guardrails-server';

const CONFIG_KEY = 'ctf:system-config';

interface GuardrailsRequest {
  input: string;
  apiKey?: string;
  endpoint?: string;
}

interface SystemConfig {
  enabled: boolean;
  guardrailsKey?: string;
  guardrailsEndpoint?: string;
}

export async function POST(request: NextRequest) {
  try {
    // Verify authentication with HMAC-signed token
    const token = request.cookies.get('auth-token')?.value;
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    const payload = await verifySession(token);
    if (!payload) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401 });
    }

    // Rate limit to protect the upstream quota and keep cost-amp attacks off.
    const kvForLimit = getKV();
    const grLimit = await checkRateLimit(kvForLimit, {
      identifier: `guardrails:user:${payload.id}`,
      limit: 30,
      windowSeconds: 60,
    });
    if (!grLimit.allowed) {
      return tooManyRequestsResponse(grLimit);
    }

    const body: GuardrailsRequest = await request.json();
    const { input, endpoint } = body;
    let { apiKey } = body;

    if (!input) {
      return NextResponse.json({ error: 'input is required' }, { status: 400 });
    }

    // Endpoint follows the key: a user-supplied key goes to the user's
    // endpoint (if any), the admin system key goes to the admin-configured
    // endpoint. Mixing them would send the system key to an endpoint the
    // admin didn't choose, and fail when the admin uses a non-default region.
    let guardrailsEndpoint: string | undefined = endpoint;

    // If no user-supplied key, use the admin system key read fresh from KV,
    // so a key replaced in the admin panel takes effect immediately.
    if (!apiKey || apiKey.length === 0) {
      const configStr = await getKV().get(CONFIG_KEY);
      if (configStr) {
        const config: SystemConfig = JSON.parse(configStr);
        if (config.enabled && config.guardrailsKey) {
          apiKey = config.guardrailsKey;
          guardrailsEndpoint = config.guardrailsEndpoint || undefined;
        }
      }
    }

    if (!apiKey || apiKey.length === 0) {
      return NextResponse.json(
        { error: 'No guardrails API key available. Configure in settings or contact administrator.' },
        { status: 400 }
      );
    }

    // Endpoint validation and the default are handled by callGuardrails().
    const result = await callGuardrails(input, apiKey, guardrailsEndpoint);

    if (result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status && result.status >= 400 ? result.status : 502 }
      );
    }

    return NextResponse.json({
      allowed: result.allowed,
      blocked: result.blocked,
      outcome: result.outcome,
      reason: result.reason,
      categories: result.categories,
    });
  } catch (error) {
    console.error('Guardrails proxy error:', error);
    return NextResponse.json(
      { error: 'Failed to check with guardrails' },
      { status: 500 }
    );
  }
}
