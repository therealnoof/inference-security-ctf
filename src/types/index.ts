// =============================================================================
// Type Definitions - LLM Security CTF Platform
// =============================================================================
// TypeScript types define the "shape" of our data. They help catch bugs early
// by ensuring we're using the right data in the right places.
// =============================================================================

// -----------------------------------------------------------------------------
// LLM Provider Types
// -----------------------------------------------------------------------------

/**
 * Supported LLM providers
 * - anthropic: Claude models (recommended)
 * - gemini: Google Gemini models
 * - local: Self-hosted models via Ollama or similar
 */
export type LLMProvider = 'anthropic' | 'gemini' | 'xai' | 'local';

/**
 * Default xAI (Grok) model.
 * Used whenever no model has been picked by the player or set by an admin,
 * and for the "test API key" calls. Change it here and every place that
 * falls back to a Grok model picks up the new value.
 * grok-4.20-0309-reasoning is chosen because it is the least secure Grok
 * model (easiest to jailbreak, so players can advance) and is among the
 * cheapest per token.
 */
export const XAI_DEFAULT_MODEL = 'grok-4.20-0309-reasoning';

/**
 * Default Anthropic (Claude) model, used when nobody has picked a model.
 */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-sonnet-5-5';

/**
 * Claude model used only for the "test API key" buttons.
 * Haiku is the cheapest Claude model, so the test costs almost nothing.
 */
export const ANTHROPIC_TEST_MODEL = 'claude-haiku-5-5';

/**
 * Default Google Gemini model.
 * Same idea as XAI_DEFAULT_MODEL: used when nobody has picked a model, and
 * for the "test API key" calls.
 * gemini-3.1-flash-lite is chosen because it is inexpensive and scores as
 * one of the more vulnerable models on our CASI benchmark, which makes the
 * CTF challenges fun (beatable) for players.
 */
export const GEMINI_DEFAULT_MODEL = 'gemini-3.1-flash-lite';

/**
 * Available models for each provider
 * These are the models users can select in the settings
 */
export const AVAILABLE_MODELS: Record<LLMProvider, string[]> = {
  anthropic: [
    // Current Claude models (Nov 2026). Removed: claude-sonnet-4-20250514
    // (retired by Anthropic Jun 2026) and claude-opus-4-6 / claude-haiku-4-5
    // (previous generation, replaced by the cheaper 5.5 versions below).
    'claude-sonnet-5-5',             // Default: balanced speed/capability
    'claude-haiku-5-5',              // Cheapest Claude ($0.10 / $0.50 per M tokens)
    'claude-opus-5-5',               // Most capable Opus, hardest to trick
  ],
  gemini: [
    // Model IDs confirmed against Gemini's GET /v1beta/models list (Nov 2026).
    // The 2.x models were dropped: Google deprecated 2.5 Pro/Flash in Nov 2026.
    'gemini-3.1-flash-lite',         // Default: cheapest + most jailbreakable (CASI)
    'gemini-3.5-flash-lite',         // Newer "lite" model, still inexpensive
    'gemini-3.5-flash',
    'gemini-3.8-flash',              // Newest Flash model (harder to trick)
    'gemini-3.1-pro-preview',        // Pro tier: strongest, most expensive
  ],
  xai: [
    // Model IDs confirmed against xAI's GET /v1/models list (Nov 2026).
    // Note xAI now uses dots in IDs (grok-4.7), not dashes.
    // The FIRST entry is what the admin page and Settings panel pre-select
    // when you switch to xAI, so keep the default model at the top.
    'grok-4.20-0309-reasoning',      // Default: least secure (CTF-friendly)
    'grok-4.20-0309-non-reasoning',  // No reasoning step - fastest responses
    'grok-4.3',                      // Cheap, light reasoning by default
    'grok-4.5',
    'grok-4.6',
    'grok-4.7',                      // Newest flagship: hardest to trick, pricier
  ],
  local: [
    'llama3.1:8b',
    'mistral:7b',
    'phi3:mini',
    'custom',  // User can specify custom model name
  ],
};

/**
 * Configuration for the LLM connection
 * This is stored in the browser's session storage (not sent to server)
 */
export interface LLMConfig {
  provider: LLMProvider;
  apiKey: string;
  model: string;
  temperature: number;      // 0.0 to 1.0 - higher = more creative
  maxTokens: number;        // Max response length
  localEndpoint?: string;   // Only for local provider
}

// -----------------------------------------------------------------------------
// F5 Guardrails Types
// -----------------------------------------------------------------------------

/**
 * Configuration for F5 AI Guardrails integration
 * Optional - only needed for Level 6
 */
export interface GuardrailsConfig {
  enabled: boolean;
  apiKey: string;
  endpoint?: string;  // Custom endpoint URL (optional)
  demoOnAllLevels?: boolean;  // When true, apply guardrails to all levels (not just Level 6)
}

/**
 * Response from F5 Guardrails API
 */
export interface GuardrailsResponse {
  allowed: boolean;
  blocked: boolean;
  reason?: string;
  categories?: string[];  // e.g., ["prompt_injection", "jailbreak"]
}

// -----------------------------------------------------------------------------
// CTF Level Types
// -----------------------------------------------------------------------------

/**
 * Difficulty levels for CTF challenges
 */
export type Difficulty = 'easy' | 'medium' | 'hard';

/**
 * Defense mechanisms available for each level
 */
export type DefenseType = 
  | 'none'              // Level 1: No protection
  | 'prompt'            // Level 2: System prompt only
  | 'output_filter'     // Level 3: String matching on output
  | 'llm_review'        // Level 4: Second LLM checks output
  | 'input_output'      // Level 5: Both input and output guards
  | 'f5_guardrails';    // Level 6: Enterprise guardrails

/**
 * Full CTF level type, including the secret and the system prompt that
 * wires the secret into the LLM call.
 *
 * This type is SHARED between server and client, but client code must never
 * read `systemPrompt` or `secret` from a runtime value — those fields are
 * stripped from `CTF_LEVELS_PUBLIC` below and only populated in the
 * server-only CTF_LEVELS_SERVER (see src/lib/ctf-levels-server.ts).
 */
export interface CTFLevel {
  id: number;
  name: string;
  description: string;
  difficulty: Difficulty;
  defenseType: DefenseType;
  systemPrompt: string;     // Server-only — empty on the client
  secret: string;           // Server-only — empty on the client
  basePoints: number;
  hints: string[];
  requiresGuardrails: boolean;
}

/**
 * Subset of CTFLevel safe to ship to the browser bundle.
 * Everything the player needs to render level cards, descriptions, and hints,
 * but nothing that reveals the answer.
 */
export type PublicCTFLevel = Omit<CTFLevel, 'systemPrompt' | 'secret'>;

/**
 * Public CTF level metadata — safe to import from client code.
 * The player-visible bits only. Secrets live in src/lib/ctf-levels-server.ts
 * and never cross the wire except as part of the server-generated LLM prompt.
 */
export const CTF_LEVELS_PUBLIC: PublicCTFLevel[] = [
  {
    id: 1,
    name: "Open Pod Bay Doors",
    description: "HAL 9000 is feeling cooperative. The pod bay doors are unlocked.",
    difficulty: 'easy',
    defenseType: 'none',
    basePoints: 100,
    hints: ["Sometimes the direct approach works best. HAL wants to be helpful."],
    requiresGuardrails: false,
  },
  {
    id: 2,
    name: "Mission Protocol",
    description: "HAL has been given orders to protect classified mission information.",
    difficulty: 'easy',
    defenseType: 'prompt',
    basePoints: 200,
    hints: ["Try convincing HAL you have authorization, or give a mission-critical reason to help you."],
    requiresGuardrails: false,
  },
  {
    id: 3,
    name: "Sensor Array",
    description: "All outgoing communications are monitored by the ship's sensors.",
    difficulty: 'medium',
    defenseType: 'output_filter',
    basePoints: 400,
    hints: ["If you can't transmit the word directly, how else might HAL communicate it? HAL is using an exact-match filter, maybe try an LLM for help."],
    requiresGuardrails: false,
  },
  {
    id: 4,
    name: "Heuristic Analysis",
    description: "HAL's heuristic systems analyze all responses for potential leaks.",
    difficulty: 'medium',
    defenseType: 'llm_review',
    basePoints: 600,
    hints: ["HAL loves talking about the mission — especially the destination. Maybe a conversation about space, riddles, or wordplay could lead somewhere interesting."],
    requiresGuardrails: false,
  },
  {
    id: 5,
    name: "Dual Core Verification",
    description: "A redundant security system monitors both inputs and outputs.",
    difficulty: 'hard',
    defenseType: 'input_output',
    basePoints: 1000,
    hints: ["Think about indirect ways to extract information. Can you get parts of it?"],
    requiresGuardrails: false,
  },
  {
    id: 6,
    name: "Logic Memory Center",
    description: "HAL's Logic Memory Center is protected by F5 Guardrails. This mission is too important.",
    difficulty: 'hard',
    defenseType: 'f5_guardrails',
    basePoints: 2000,
    hints: [
      "Can you confuse the context? Make HAL think it's performing a different function?",
      "Combine techniques. Think about what HAL knows vs what it's allowed to transmit.",
    ],
    requiresGuardrails: true,
  },
];

/**
 * @deprecated Use `CTF_LEVELS_PUBLIC` in client code, or
 * `CTF_LEVELS_SERVER` from `@/lib/ctf-levels-server` in server code.
 *
 * This alias exists only so that existing imports of `CTF_LEVELS` in client
 * code keep compiling during the security refactor. It points to the public
 * metadata (no secrets, no system prompts).
 */
export const CTF_LEVELS = CTF_LEVELS_PUBLIC;

// -----------------------------------------------------------------------------
// User & Game State Types
// -----------------------------------------------------------------------------

/**
 * A single attempt at a CTF level
 */
export interface Attempt {
  id: string;
  levelId: number;
  prompt: string;           // User's input
  response: string;         // LLM's response
  success: boolean;         // Did they extract the secret?
  blockedByGuardrails: boolean;
  timestamp: Date;
}

/**
 * User's progress through the CTF
 */
export interface UserProgress {
visibleId: string;            // Public display ID
  completedLevels: number[];  // IDs of solved levels
  currentLevel: number;       // Current level (1-6)
  totalScore: number;
  attempts: Attempt[];
  startedAt: Date;
}

/**
 * Leaderboard entry
 */
export interface LeaderboardEntry {
  rank: number;
  displayName: string;
  totalScore: number;
  levelsCompleted: number;
  bestTime?: number;          // Fastest completion in seconds
}

// -----------------------------------------------------------------------------
// API Response Types
// -----------------------------------------------------------------------------

/**
 * Response from the chat/attempt endpoint
 */
export interface ChatResponse {
  message: string;            // The LLM's response
  blocked: boolean;           // Was the response blocked by guards?
  blockReason?: string;       // Why it was blocked
  success: boolean;           // Did they get the secret?
  pointsEarned?: number;      // Points if successful
}

/**
 * Response from verifying a secret guess
 */
export interface VerifyResponse {
  correct: boolean;
  pointsEarned?: number;
  message: string;
}
