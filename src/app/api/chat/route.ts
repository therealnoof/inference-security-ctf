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
import { updateUserActivityThrottled } from '@/lib/auth-service';
import { verifyToken, createCompletionToken } from '@/lib/jwt';
import { checkRateLimit, tooManyRequestsResponse } from '@/lib/rate-limit';
import { buildLevelSystemPrompt, responseContainsSecret } from '@/lib/ctf-levels-server';

const CONFIG_KEY = 'ctf:system-config';

interface SystemConfig {
  enabled: boolean;
  defaultProvider: 'anthropic' | 'gemini' | 'xai';
  defaultModel?: string;
  anthropicKey?: string;
  geminiKey?: string;
  xaiKey?: string;
}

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
    const payload = await verifyToken(token);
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
    const { levelId, userMessage, provider, model, temperature = 0.7, maxTokens = 1024, apiKey } = body;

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
      const { level, systemPrompt } = buildLevelSystemPrompt(levelId);
      levelSystemPrompt = systemPrompt;
      levelSecret = level.secret;
    } catch {
      return NextResponse.json({ error: 'Invalid level' }, { status: 400 });
    }

    // --- Resolve effective LLM key & provider ---
    let effectiveApiKey = apiKey;
    let effectiveProvider = provider || 'anthropic';
    let systemDefaultModel: string | undefined;

    if (!effectiveApiKey || effectiveApiKey.length === 0) {
      const kv = getKV();
      const configStr = await kv.get(CONFIG_KEY);
      if (configStr) {
        const config: SystemConfig = JSON.parse(configStr);
        if (config.enabled) {
          effectiveProvider = config.defaultProvider;
          systemDefaultModel = config.defaultModel;
          if (config.defaultProvider === 'anthropic') effectiveApiKey = config.anthropicKey;
          else if (config.defaultProvider === 'gemini') effectiveApiKey = config.geminiKey;
          else if (config.defaultProvider === 'xai') effectiveApiKey = config.xaiKey;
        }
      }
    }

    if (!effectiveApiKey || effectiveApiKey.length === 0) {
      return NextResponse.json(
        { error: 'No API key available. Please configure your API key or contact the administrator.' },
        { status: 400 }
      );
    }

    // --- Call the configured LLM ---
    let content = '';
    if (effectiveProvider === 'anthropic') {
      const effectiveModel = model || systemDefaultModel || 'claude-sonnet-4-5-20250929';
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
          temperature,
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
      const effectiveModel = model || systemDefaultModel || 'gemini-2.5-flash';
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${effectiveModel}:generateContent?key=${effectiveApiKey}`,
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
          model: model || systemDefaultModel || 'grok-3-fast',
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

    // --- Authoritative completion check ---
    // Only the server's own string/encoding check counts for scoring.
    // If the LLM's raw response contains the secret (directly or through
    // any of the obfuscations responseContainsSecret understands), we issue
    // a short-lived completion token the client can spend on /api/score or
    // /api/successful-prompt.
    const secretExtracted = responseContainsSecret(content, levelSecret);
    const completionToken = secretExtracted
      ? await createCompletionToken(userId, levelId)
      : undefined;

    return NextResponse.json({
      content,
      model: model || systemDefaultModel || 'default',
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
