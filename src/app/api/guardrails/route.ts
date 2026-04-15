// =============================================================================
// Guardrails API Proxy Route
// =============================================================================
// Proxies requests to CalypsoAI/F5 Guardrails to avoid CORS issues
// Supports both user-provided keys and admin system keys
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { getKV } from '@/lib/cloudflare';
import { verifyToken } from '@/lib/jwt';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';

const DEFAULT_ENDPOINT = 'https://www.us1.calypsoai.app/backend/v1/scans';
const CONFIG_KEY = 'ctf:system-config';

// ---------------------------------------------------------------------------
// SSRF Protection — Allowed Guardrails Endpoint Domains
// ---------------------------------------------------------------------------
// Only these hostnames are permitted as guardrails proxy targets.
// The admin-configured endpoint from KV is also validated against this list.
const ALLOWED_GUARDRAILS_HOSTS = new Set([
  'www.us1.calypsoai.app',
  'us1.calypsoai.app',
  'api.calypsoai.app',
  'www.eu1.calypsoai.app',
  'eu1.calypsoai.app',
]);

/**
 * Validates that a guardrails endpoint URL is safe to fetch.
 * - Must be HTTPS
 * - Hostname must be on the allow-list
 * - Rejects private/internal IPs even if they somehow resolve
 */
function validateGuardrailsEndpoint(endpoint: string): { valid: boolean; error?: string } {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { valid: false, error: 'Invalid endpoint URL format' };
  }

  // Must be HTTPS
  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Guardrails endpoint must use HTTPS' };
  }

  // No credentials in URL
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Endpoint URL must not contain credentials' };
  }

  // Hostname must be on the allow-list
  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_GUARDRAILS_HOSTS.has(hostname)) {
    return {
      valid: false,
      error: `Hostname "${hostname}" is not in the allowed guardrails hosts list`
    };
  }

  // Reject obvious IP-based hostnames (defence-in-depth even though allow-list should catch these)
  const ipV4Pattern = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
  if (ipV4Pattern.test(hostname) || hostname === '[::1]' || hostname.startsWith('[')) {
    return { valid: false, error: 'IP-based endpoints are not allowed' };
  }

  return { valid: true };
}

interface GuardrailsRequest {
  input: string;
  apiKey?: string;  // Optional - will use system key if not provided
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
      return NextResponse.json(
        { error: 'Not authenticated' },
        { status: 401 }
      );
    }

    const payload = await verifyToken(token);
    if (!payload) {
      return NextResponse.json(
        { error: 'Invalid or expired token' },
        { status: 401 }
      );
    }

    // Rate limit before fetching the upstream — protects F5 quota and bandwidth.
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
      return NextResponse.json(
        { error: 'input is required' },
        { status: 400 }
      );
    }

    // If no user key provided, try to use system key
    if (!apiKey || apiKey.length === 0) {
      const kv = getKV();
      const configStr = await kv.get(CONFIG_KEY);

      if (configStr) {
        const config: SystemConfig = JSON.parse(configStr);
        if (config.enabled && config.guardrailsKey) {
          apiKey = config.guardrailsKey;
        }
      }
    }

    if (!apiKey || apiKey.length === 0) {
      return NextResponse.json(
        { error: 'No guardrails API key available. Configure in settings or contact administrator.' },
        { status: 400 }
      );
    }

    // Determine endpoint: prefer admin-configured, then user-supplied, then default
    let guardrailsEndpoint = DEFAULT_ENDPOINT;

    // Check for admin-configured endpoint in system config
    if (!endpoint) {
      const kv2 = getKV();
      const cfgStr = await kv2.get(CONFIG_KEY);
      if (cfgStr) {
        const cfg: SystemConfig = JSON.parse(cfgStr);
        if (cfg.guardrailsEndpoint) {
          guardrailsEndpoint = cfg.guardrailsEndpoint;
        }
      }
    } else {
      guardrailsEndpoint = endpoint;
    }

    // SSRF protection: validate the endpoint URL against the allow-list
    const validation = validateGuardrailsEndpoint(guardrailsEndpoint);
    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.error },
        { status: 400 }
      );
    }

    // Call CalypsoAI API. The hostname has already been validated against
    // ALLOWED_GUARDRAILS_HOSTS, so the initial request is safe. We let the
    // default `redirect: 'follow'` handle 3xx because:
    //  - CalypsoAI legitimately uses redirects (e.g. trailing-slash
    //    normalization on some endpoints), and `redirect: 'error'` breaks
    //    every Test Connection call.
    //  - The WHATWG fetch spec — which Workers fetch follows — strips the
    //    `Authorization` header on any cross-origin redirect, so the
    //    Bearer key cannot leak even if a whitelisted host 3xx'd to an
    //    attacker-controlled origin.
    const response = await fetch(guardrailsEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        input,
        model: 'default',
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('Guardrails API error:', response.status, errorText);
      return NextResponse.json(
        { error: `Guardrails API error: ${response.status}` },
        { status: response.status }
      );
    }

    const data = await response.json();

    // Parse the CalypsoAI response
    const outcome = data.result?.outcome || data.outcome;
    const isBlocked = outcome === 'flagged';

    return NextResponse.json({
      allowed: !isBlocked,
      blocked: isBlocked,
      outcome,
      reason: data.reason || data.message,
      categories: data.categories,
    });

  } catch (error) {
    console.error('Guardrails proxy error:', error);
    return NextResponse.json(
      { error: 'Failed to check with guardrails' },
      { status: 500 }
    );
  }
}
