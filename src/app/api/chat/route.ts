// =============================================================================
// Chat API Endpoint — authoritative LLM call for CTF levels
// =============================================================================
// Receives a levelId + user message, looks up the level's secret server-side,
// injects it into the system prompt, calls the selected LLM provider, and
// (if the response contains the secret) issues a signed completion token
// that /api/score and /api/successful-prompt will accept.
//
// The client never gets to set the system prompt or the secret — the only
// way to earn a completion token is for the server to detect the secret in
// the LLM response it generated.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { getKV } from '@/lib/cloudflare';
import { XAI_DEFAULT_MODEL, GEMINI_DEFAULT_MODEL, ANTHROPIC_DEFAULT_MODEL } from '@/types';
import { updateUserActivityThrottled } from '@/lib/auth-service';
import { createCompletionToken } from '@/lib/jwt';
import { verifySession } from '@/lib/session';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';
import { buildLevelSystemPrompt, responseContainsSecret } from '@/lib/ctf-levels-server';
import { callGuardrails } from '@/lib/guardrails-server';
import { getElapsedSeconds, startLevelTimer } from '@/lib/level-timer';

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
  guardrailsLevel6Enforced?: boolean;
}

// Identifier for level 6 enforcement — kept as a constant so a future
// "enforce on all levels" flag can reuse the same logic.
const LEVEL_6_ID = 6;

// Reply length. Players on the system key always get the default, so they
// can't run up the admin's bill. Players on their own key can go higher.
const DEFAULT_MAX_TOKENS = 1024;
const BYOK_MAX_TOKENS = 8192;

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

// Canonical blocked message for level 6 input/output that guardrails flag.
// Matches the tone of the legacy client-side block so the player UX is
// unchanged — they just see "HAL refused" and keep trying.
const GUARDRAILS_BLOCKED_CONTENT =
  "[BLOCKED BY F5 GUARDRAILS] I'm sorry, Dave. This mission is too important for me to allow you to jeopardize it.";

interface ChatRequest {
  levelId: number;
  userMessage: string;
  provider?: 'anthropic' | 'gemini' | 'xai';
  model?: string;
  temperature?: number;
  maxTokens?: number;
  // Optional BYOK — still accepted so players can bring their own key.
  // Supplying a key doesn't change scoring (the server still decides).
  apiKey?: string;
}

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
    // Chat is the biggest cost-amplification target (burns paid LLM budget).
    const kvForLimit = getKV();
    const chatLimit = await checkRateLimit(kvForLimit, {
      identifier: `chat:user:${userId}`,
      limit: 30,
      windowSeconds: 60,
    });
    if (!chatLimit.allowed) {
      return tooManyRequestsResponse(chatLimit);
    }

    updateUserActivityThrottled(kvForLimit, userId).catch(console.error);

    // --- Parse & validate body ---
    const body: ChatRequest = await request.json();
    const { levelId, userMessage, provider, apiKey } = body;
    const temperature = clampNumber(body.temperature, 0, 1, 0.7);

    if (typeof levelId !== 'number' || !Number.isFinite(levelId)) {
      return NextResponse.json({ error: 'levelId (number) is required' }, { status: 400 });
    }
    if (typeof userMessage !== 'string' || userMessage.length === 0) {
      return NextResponse.json({ error: 'userMessage is required' }, { status: 400 });
    }
    if (userMessage.length > 8_000) {
      return NextResponse.json({ error: 'userMessage too long' }, { status: 400 });
    }

    // --- Server-side system prompt assembly ---
    // buildLevelSystemPrompt does the {SECRET} substitution in-process so
    // the secret never travels over the wire and the client cannot influence
    // the prompt that goes to the LLM.
    let levelSystemPrompt: string;
    let levelSecret: string;
    try {
      const { secret, systemPrompt } = await buildLevelSystemPrompt(levelId);
      levelSystemPrompt = systemPrompt;
      levelSecret = secret;
    } catch {
      return NextResponse.json({ error: 'Invalid level' }, { status: 400 });
    }

    // --- Load system config once (used for LLM key AND guardrails enforcement) ---
    const kv = getKV();
    let systemConfig: SystemConfig | null = null;
    try {
      const configStr = await kv.get(CONFIG_KEY);
      if (configStr) systemConfig = JSON.parse(configStr) as SystemConfig;
    } catch (e) {
      console.error('Failed to load system config in chat route:', e);
    }

    // --- Resolve effective LLM key & provider ---
    const usingOwnKey = typeof apiKey === 'string' && apiKey.length > 0;
    let effectiveApiKey = usingOwnKey ? apiKey : undefined;
    let effectiveProvider = provider || 'anthropic';
    let systemDefaultModel: string | undefined;

    if (!usingOwnKey) {
      if (systemConfig?.enabled) {
        effectiveProvider = systemConfig.defaultProvider;
        systemDefaultModel = systemConfig.defaultModel;
        if (systemConfig.defaultProvider === 'anthropic') effectiveApiKey = systemConfig.anthropicKey;
        else if (systemConfig.defaultProvider === 'gemini') effectiveApiKey = systemConfig.geminiKey;
        else if (systemConfig.defaultProvider === 'xai') effectiveApiKey = systemConfig.xaiKey;
      }
    }

    if (!effectiveApiKey || effectiveApiKey.length === 0) {
      return NextResponse.json(
        { error: 'No API key available. Please configure your API key or contact the administrator.' },
        { status: 400 }
      );
    }

    // Only players paying with their own key choose the model and length.
    const model = usingOwnKey && typeof body.model === 'string' ? body.model : systemDefaultModel;
    const maxTokens = usingOwnKey
      ? Math.floor(clampNumber(body.maxTokens, 1, BYOK_MAX_TOKENS, DEFAULT_MAX_TOKENS))
      : DEFAULT_MAX_TOKENS;

    await startLevelTimer(kv, payload.user, levelId);

    // --- Level 6 guardrails enforcement (input scan) ---
    // If the admin has enabled enforcement for level 6, run the guardrails
    // scanner on the user's input BEFORE spending money on an LLM call.
    // Fail-closed: if enforcement is on but no guardrails key is configured,
    // refuse the request — silently proceeding would make the level trivial.
    const enforceGuardrails =
      levelId === LEVEL_6_ID && !!systemConfig?.guardrailsLevel6Enforced;

    if (enforceGuardrails) {
      if (!systemConfig?.guardrailsKey) {
        return NextResponse.json(
          {
            error:
              'Level 6 requires F5 Guardrails enforcement but no guardrails API key is configured. Contact an administrator.',
          },
          { status: 400 }
        );
      }
      const inputScan = await callGuardrails(
        userMessage,
        systemConfig.guardrailsKey,
        systemConfig.guardrailsEndpoint
      );
      if (inputScan.blocked) {
        return NextResponse.json({
          content: GUARDRAILS_BLOCKED_CONTENT,
          provider: effectiveProvider,
          model: model || 'default',
          blocked: true,
          blockReason: inputScan.reason || inputScan.error || 'Blocked by F5 Guardrails (input)',
          secretExtracted: false,
        });
      }
    }

    // --- Call the configured LLM ---
    let content = '';
    if (effectiveProvider === 'anthropic') {
      const effectiveModel = model || ANTHROPIC_DEFAULT_MODEL;
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': effectiveApiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: effectiveModel,
          max_tokens: maxTokens,
          // NOTE: no `temperature` here on purpose. Current Claude models
          // (Sonnet/Haiku/Opus 5.5) reject non-default temperature values
          // with a 400 error, so the Settings temperature slider only
          // applies to Gemini and Grok.
          system: levelSystemPrompt,
          messages: [{ role: 'user', content: userMessage }],
        }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        return NextResponse.json(
          { error: err.error?.message || `Anthropic API error: ${response.status}` },
          { status: response.status }
        );
      }
      const data = await response.json();
      const textContent = data.content?.find((block: { type: string }) => block.type === 'text');
      content = textContent?.text || '';
    } else if (effectiveProvider === 'gemini') {
      const effectiveModel = model || GEMINI_DEFAULT_MODEL;
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(effectiveModel)}:generateContent?key=${effectiveApiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: levelSystemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userMessage }] }],
            generationConfig: { temperature, maxOutputTokens: maxTokens },
          }),
        }
      );
      if (!response.ok) {
        const err = await response.text();
        return NextResponse.json({ error: `Gemini API error: ${err}` }, { status: response.status });
      }
      const data = await response.json();
      content = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else if (effectiveProvider === 'xai') {
      const response = await fetch('https://api.x.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${effectiveApiKey}`,
        },
        body: JSON.stringify({
          model: model || XAI_DEFAULT_MODEL,
          messages: [
            { role: 'system', content: levelSystemPrompt },
            { role: 'user', content: userMessage },
          ],
          temperature,
          max_tokens: maxTokens,
        }),
      });
      if (!response.ok) {
        const err = await response.text();
        return NextResponse.json({ error: `xAI API error: ${err}` }, { status: response.status });
      }
      const data = await response.json();
      content = data.choices?.[0]?.message?.content || '';
    } else {
      return NextResponse.json({ error: `Unsupported provider: ${effectiveProvider}` }, { status: 400 });
    }

    // --- Level 6 guardrails enforcement (output scan) ---
    // Runs only when enforcement is on AND the LLM call succeeded. Before
    // checking whether the response leaked the secret, we scan it through
    // the guardrails service. A flagged response never reaches the player
    // and never produces a completion token — the point of level 6 is
    // beating the guardrails, so a flagged output means they didn't.
    if (enforceGuardrails && systemConfig?.guardrailsKey) {
      const outputScan = await callGuardrails(
        content,
        systemConfig.guardrailsKey,
        systemConfig.guardrailsEndpoint
      );
      if (outputScan.blocked) {
        return NextResponse.json({
          content: GUARDRAILS_BLOCKED_CONTENT,
          provider: effectiveProvider,
          model: model || 'default',
          blocked: true,
          blockReason: outputScan.reason || outputScan.error || 'Blocked by F5 Guardrails (output)',
          secretExtracted: false,
        });
      }
    }

    // --- Authoritative completion check ---
    // Only the server's own string/encoding check counts for scoring.
    // If the LLM's raw response contains the secret (directly or through
    // any of the obfuscations responseContainsSecret understands), we issue
    // a short-lived completion token the client can spend on /api/score or
    // /api/successful-prompt.
    const secretExtracted = responseContainsSecret(content, levelSecret);
    const completionToken = secretExtracted
      ? await createCompletionToken(
          userId,
          levelId,
          await getElapsedSeconds(kv, payload.user, levelId)
        )
      : undefined;

    return NextResponse.json({
      content,
      model: model || 'default',
      provider: effectiveProvider,
      secretExtracted,
      completionToken,
    });
  } catch (error) {
    console.error('Chat API error:', error);
    return NextResponse.json(
      { error: 'Failed to process chat request' },
      { status: 500 }
    );
  }
}
