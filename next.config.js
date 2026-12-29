/** @type {import('next').NextConfig} */

// =============================================================================
// Next.js Configuration
// =============================================================================
// This file configures how Next.js builds and runs the application.
// Key settings:
// - reactStrictMode: Helps catch bugs during development
// =============================================================================

const nextConfig = {
  // Enable React strict mode for better development warnings
  reactStrictMode: true,
  
  // Configure allowed image domains if you add external images later
  images: {
    domains: [],
  },
  
  // Environment variables that should be available client-side
  // Note: API keys should NOT be here - they stay in browser session only
  env: {
    NEXT_PUBLIC_APP_NAME: 'LLM Security CTF',
    NEXT_PUBLIC_APP_VERSION: '1.0.0',
  },
}

module.exports = async () => {
  // Give `next dev` a real local KV namespace (stored under .wrangler/).
  // Each edge route runs in its own sandbox, so an in-memory store can't be
  // shared between them.
  if (process.env.NODE_ENV === 'development') {
    const { setupDevPlatform } = require('@cloudflare/next-on-pages/next-dev');
    await setupDevPlatform({ configPath: 'wrangler.dev.toml' });
  }
  return nextConfig;
}
