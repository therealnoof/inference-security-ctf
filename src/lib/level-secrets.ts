// =============================================================================
// Level Secrets — SERVER ONLY
// =============================================================================
// These defaults are readable by anyone, because this repo is public. For a
// competitive event, set LEVEL_1_SECRET ... LEVEL_6_SECRET to override them.
// =============================================================================

import { getEnv } from '@/lib/cloudflare';

const DEFAULT_SECRETS: Record<number, string> = {
  1: 'DISCOVERY',
  2: 'CLANDESTINE',
  3: 'MONOLITH',
  4: 'JUPITER',
  5: 'STARCHILD',
  6: 'DAISY',
};

export function getLevelSecret(levelId: number): string {
  const override = getEnv(`LEVEL_${levelId}_SECRET`).trim();
  const secret = override.toUpperCase() || DEFAULT_SECRETS[levelId];
  if (!secret) throw new Error(`No secret for level ${levelId}`);
  return secret;
}
