// =============================================================================
// System Config API Route
// =============================================================================
// Handles system-wide configuration like admin API keys
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from "next/server";
import { getKV } from "@/lib/cloudflare";
import { verifyToken } from "@/lib/jwt";
import { logAdminAction } from "@/lib/auth-service";

const CONFIG_KEY = 'ctf:system-config';

interface SystemConfig {
  enabled: boolean;
  defaultProvider: 'anthropic' | 'gemini' | 'xai';
  defaultModel?: string;
  anthropicKey?: string;
  geminiKey?: string;
  xaiKey?: string;
  guardrailsKey?: string;
  guardrailsEndpoint?: string;
  guardrailsVisible?: boolean;
}

// GET /api/config - Get system config (public, but keys are masked)
export async function GET(request: NextRequest) {
  try {
    const kv = getKV();
    const configStr = await kv.get(CONFIG_KEY);

    if (!configStr) {
      return NextResponse.json({
        enabled: false,
        defaultProvider: 'anthropic',
      });
    }

    const config: SystemConfig = JSON.parse(configStr);

    // Return config with masked keys for non-admin requests
    // Check if this is an admin request (has valid auth token with admin role)
    const token = request.cookies.get('auth-token')?.value;
    let isAdmin = false;

    if (token) {
      const payload = await verifyToken(token);
      if (payload) {
        isAdmin = payload.role === 'admin' || payload.role === 'superadmin';
      }
    }

    if (isAdmin) {
      // Return full config for admins
      return NextResponse.json(config);
    }

    // For regular users, just return whether keys are enabled and which provider
    return NextResponse.json({
      enabled: config.enabled,
      defaultProvider: config.defaultProvider,
      hasAnthropicKey: !!config.anthropicKey,
      hasGeminiKey: !!config.geminiKey,
      hasXaiKey: !!config.xaiKey,
      hasGuardrailsKey: !!config.guardrailsKey,
      guardrailsVisible: !!config.guardrailsVisible,
    });
  } catch (error) {
    console.error('Error fetching config:', error);
    return NextResponse.json(
      { error: 'Failed to fetch config' },
      { status: 500 }
    );
  }
}

// POST /api/config - Update system config (admin only)
export async function POST(request: NextRequest) {
  try {
    // Check admin auth
    const token = request.cookies.get('auth-token')?.value;
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let isAdmin = false;
    const postPayload = await verifyToken(token);
    if (postPayload) {
      isAdmin = postPayload.role === 'admin' || postPayload.role === 'superadmin';
    }

    if (!isAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const kv = getKV();
    const body = await request.json();

    const config: SystemConfig = {
      enabled: body.enabled || false,
      defaultProvider: body.defaultProvider || 'anthropic',
      defaultModel: body.defaultModel,
      anthropicKey: body.anthropicKey,
      geminiKey: body.geminiKey,
      xaiKey: body.xaiKey,
      guardrailsKey: body.guardrailsKey,
      guardrailsEndpoint: body.guardrailsEndpoint,
      guardrailsVisible: !!body.guardrailsVisible,
    };

    await kv.put(CONFIG_KEY, JSON.stringify(config));

    // Audit log the config change (don't log actual key values)
    logAdminAction(kv, {
      adminId: postPayload!.id,
      adminEmail: postPayload!.email,
      action: 'update_system_config',
      targetType: 'system',
      details: {
        enabled: config.enabled,
        defaultProvider: config.defaultProvider,
        defaultModel: config.defaultModel,
        hasAnthropicKey: !!config.anthropicKey,
        hasGeminiKey: !!config.geminiKey,
        hasXaiKey: !!config.xaiKey,
        hasGuardrailsKey: !!config.guardrailsKey,
        guardrailsVisible: !!config.guardrailsVisible,
      },
    }).catch(console.error);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error saving config:', error);
    return NextResponse.json(
      { error: 'Failed to save config' },
      { status: 500 }
    );
  }
}
