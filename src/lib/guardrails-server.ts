// =============================================================================
// F5 / CalypsoAI Guardrails — server-side call helper
// =============================================================================
// Shared by /api/guardrails (the direct proxy used by the admin test-
// connection button and any explicit client calls) and /api/chat (when the
// admin has enabled level-6 enforcement). Centralizing the call keeps the
// SSRF allow-list and redirect semantics in one place.
// =============================================================================

const DEFAULT_ENDPOINT = 'https://www.us1.calypsoai.app/backend/v1/scans';

// Only these hostnames are permitted as guardrails targets. Any admin-
// supplied endpoint URL must resolve to one of these.
export const ALLOWED_GUARDRAILS_HOSTS = new Set([
  'www.us1.calypsoai.app',
  'us1.calypsoai.app',
  'api.calypsoai.app',
  'www.eu1.calypsoai.app',
  'eu1.calypsoai.app',
]);

export function validateGuardrailsEndpoint(
  endpoint: string
): { valid: boolean; error?: string } {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { valid: false, error: 'Invalid endpoint URL format' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Guardrails endpoint must use HTTPS' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Endpoint URL must not contain credentials' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_GUARDRAILS_HOSTS.has(hostname)) {
    return {
      valid: false,
      error: `Hostname "${hostname}" is not in the allowed guardrails hosts list`,
    };
  }

  const ipV4 = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
  if (ipV4.test(hostname) || hostname === '[::1]' || hostname.startsWith('[')) {
    return { valid: false, error: 'IP-based endpoints are not allowed' };
  }

  return { valid: true };
}

export interface GuardrailsResult {
  allowed: boolean;
  blocked: boolean;
  outcome?: string;
  reason?: string;
  categories?: string[];
  /** Populated when the guardrails call itself failed. */
  error?: string;
  /** HTTP status returned by the upstream, for observability. */
  status?: number;
}

/**
 * Call the guardrails scanner with the given input string. Returns a
 * structured result the caller can use to decide whether to block.
 *
 * Fails CLOSED: if the upstream call throws, times out, returns non-2xx,
 * or validation fails, we return `{ allowed: false, blocked: true, error: ... }`.
 * Callers that want fail-open (e.g. fall through to just processing the
 * request) must check `result.error` explicitly.
 *
 * Redirect behavior: we use the default `follow`, not `redirect: 'error'`.
 * CalypsoAI legitimately 3xx's on some paths (e.g. trailing-slash), and
 * WHATWG fetch already strips the Authorization header on cross-origin
 * redirects, so the Bearer key can't leak to an attacker-controlled target.
 */
export async function callGuardrails(
  input: string,
  apiKey: string,
  endpoint?: string
): Promise<GuardrailsResult> {
  const ep = endpoint || DEFAULT_ENDPOINT;
  const validation = validateGuardrailsEndpoint(ep);
  if (!validation.valid) {
    return { allowed: false, blocked: true, error: validation.error };
  }

  try {
    const response = await fetch(ep, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ input, model: 'default' }),
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      console.error('Guardrails API error:', response.status, bodyText.slice(0, 200));
      return {
        allowed: false,
        blocked: true,
        error: `Guardrails API error: ${response.status}`,
        status: response.status,
      };
    }

    const data = await response.json();
    const outcome = data.result?.outcome || data.outcome;
    const isBlocked = outcome === 'flagged';

    return {
      allowed: !isBlocked,
      blocked: isBlocked,
      outcome,
      reason: data.reason || data.message,
      categories: data.categories,
      status: response.status,
    };
  } catch (error) {
    console.error('Guardrails call failed:', error);
    return {
      allowed: false,
      blocked: true,
      error: 'Failed to reach guardrails service',
    };
  }
}
