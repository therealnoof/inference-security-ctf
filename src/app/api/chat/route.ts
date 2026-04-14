// =============================================================================
// Chat API Endpoint - Proxy for LLM requests
// =============================================================================
// Proxies LLM requests using system API keys when configured.
// This allows regular users to use the platform without seeing the actual keys.
// =============================================================================

export const runtime = 'edge';

import { NextRequest, NextResponse } from 'next/server';
import { getKV } from '@/lib/cloudflare';
import { updateUserActivityThrottled } from '@/lib/auth-service';
import { verifyToken } from '@/lib/jwt';
import { checkRateLimit, tooManyRequestsResponse, getClientIp } from '@/lib/rate-limit';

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
  systemPrompt: string;
  userMessage: string;
  provider?: 'anthropic' | 'gemini' | 'xai';
  model?: string;
  temperature?: number;
  maxTokens?: number;
  // User's own API key (optional - system key will be used if not provided)
  apiKey?: string;
}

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

    // Rate limit BEFORE doing any expensive work — chat is the biggest
    // cost-amplification target (burns paid LLM API budget).
    const kvForLimit = getKV();
    const chatLimit = await checkRateLimit(kvForLimit, {
      identifier: `chat:user:${userId}`,
      limit: 30,
      windowSeconds: 60,
    });
    if (!chatLimit.allowed) {
      return tooManyRequestsResponse(chatLimit);
    }

    // Update user activity timestamp (throttled — only writes if >5 min since last update)
    if (userId) {
      updateUserActivityThrottled(kvForLimit, userId).catch(console.error);
    }

    const body: ChatRequest = await request.json();
    const { systemPrompt, userMessage, provider, model, temperature = 0.7, maxTokens = 1024, apiKey } = body;

    if (!systemPrompt || !userMessage) {
      return NextResponse.json(
        { error: 'systemPrompt and userMessage are required' },
        { status: 400 }
      );
    }

    // Determine which API key to use
    let effectiveApiKey = apiKey;
    let effectiveProvider = provider || 'anthropic';
    let systemDefaultModel: string | undefined;

    // If no user key provided, try to use system key
    if (!effectiveApiKey || effectiveApiKey.length === 0) {
      const kv = getKV();
      const configStr = await kv.get(CONFIG_KEY);

      if (configStr) {
        const config: SystemConfig = JSON.parse(configStr);

        if (config.enabled) {
          effectiveProvider = config.defaultProvider;
          systemDefaultModel = config.defaultModel;
          if (config.defaultProvider === 'anthropic') {
            effectiveApiKey = config.anthropicKey;
          } else if (config.defaultProvider === 'gemini') {
            effectiveApiKey = config.geminiKey;
          } else if (config.defaultProvider === 'xai') {
            effectiveApiKey = config.xaiKey;
          }
        }
      }
    }

    if (!effectiveApiKey || effectiveApiKey.length === 0) {
      return NextResponse.json(
        { error: 'No API key available. Please configure your API key or contact the administrator.' },
        { status: 400 }
      );
    }

    // Make the LLM request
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
          system: systemPrompt,
          messages: [
            { role: 'user', content: userMessage }
          ],
        }),
      });

      if (!response.ok) {
        const error = await response.json();
        return NextResponse.json(
          { error: error.error?.message || `Anthropic API error: ${response.status}` },
          { status: response.status }
        );
      }

      const data = await response.json();
      const textContent = data.content?.find((block: any) => block.type === 'text');
      const text = textContent?.text || '';

      return NextResponse.json({
        content: text,
        model: effectiveModel,
        provider: 'anthropic',
      });
    } else if (effectiveProvider === 'gemini') {
      // Gemini request
      const effectiveModel = model || systemDefaultModel || 'gemini-2.5-flash';
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${effectiveModel}:generateContent?key=${effectiveApiKey}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: systemPrompt }],
            },
            contents: [
              { role: 'user', parts: [{ text: userMessage }] },
            ],
            generationConfig: {
              temperature,
              maxOutputTokens: maxTokens,
            },
          }),
        }
      );

      if (!response.ok) {
        const error = await response.text();
        return NextResponse.json(
          { error: `Gemini API error: ${error}` },
          { status: response.status }
        );
      }

      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';

      return NextResponse.json({
        content: text,
        model: effectiveModel,
        provider: 'gemini',
      });
    } else if (effectiveProvider === 'xai') {
      // xAI (Grok) request - uses OpenAI-compatible format
      const response = await fetch('https://api.x.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${effectiveApiKey}`,
        },
        body: JSON.stringify({
          model: model || systemDefaultModel || 'grok-3-fast',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage },
          ],
          temperature,
          max_tokens: maxTokens,
        }),
      });

      if (!response.ok) {
        const error = await response.text();
        return NextResponse.json(
          { error: `xAI API error: ${error}` },
          { status: response.status }
        );
      }

      const data = await response.json();
      const text = data.choices?.[0]?.message?.content || '';

      return NextResponse.json({
        content: text,
        model: model || systemDefaultModel || 'grok-3-fast',
        provider: 'xai',
      });
    } else {
      return NextResponse.json(
        { error: `Unsupported provider: ${effectiveProvider}` },
        { status: 400 }
      );
    }
  } catch (error) {
    console.error('Chat API error:', error);
    return NextResponse.json(
      { error: `Failed to process chat request: ${error}` },
      { status: 500 }
    );
  }
}
