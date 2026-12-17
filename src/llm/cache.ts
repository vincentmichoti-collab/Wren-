// Prompt caching that holds from turn to turn. A request is the tool list, the system prompt, then the history, which
// only grows: what one turn sent is the start of what the next turn sends. Each provider caches that common start in
// its own way, and this file gives each what it needs, without changing the order or the text of anything:
//
//  - Anthropic: explicit breakpoints. One on the system block (an hour), which also covers the tool list before it;
//    one on the message before the newest, which the previous request wrote; and one on the newest message, so the
//    next request can read everything up to it. Three of the four breakpoints the API allows.
//  - Bedrock, for Claude models: the same places as cache points.
//  - OpenAI: automatic caching of the common start, steered to one server by a cache key per conversation.
//  - Gemini and the OpenAI-compatible servers: automatic or none; the stable order is all they need.
import type { ModelMessage, SystemModelMessage } from 'ai';
import type { ProviderKind } from './providers';

export interface CachedPrompt {
  system: string | SystemModelMessage;
  messages: ModelMessage[];
  /** Options to merge into the call's provider options. */
  providerOptions?: Record<string, Record<string, unknown>>;
}

const ANTHROPIC_LONG = { anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } };
const ANTHROPIC_SHORT = { anthropic: { cacheControl: { type: 'ephemeral' } } };
const BEDROCK_POINT = { bedrock: { cachePoint: { type: 'default' } } };

/** Whether a Bedrock model takes cache points: Anthropic's models there do. */
export function bedrockCaches(modelName: string): boolean {
  return /anthropic\.claude|claude/i.test(modelName);
}

/** A short, stable key for a conversation, so the conversation's own id is not what is sent. */
export function cacheKeyOf(id: string): string {
  // FNV-1a, 32 bits, twice with different seeds: enough to keep one conversation's requests together.
  const hash = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return `wren-${hash(0x811c9dc5)}${hash(0x01000193)}`;
}

function withOptions(message: ModelMessage, options: Record<string, unknown>): ModelMessage {
  const before = (message as { providerOptions?: Record<string, Record<string, unknown>> }).providerOptions ?? {};
  const merged: Record<string, Record<string, unknown>> = { ...before };
  for (const [provider, value] of Object.entries(options)) {
    merged[provider] = { ...(before[provider] ?? {}), ...(value as Record<string, unknown>) };
  }
  return { ...message, providerOptions: merged } as ModelMessage;
}

/** Marks the newest message and the one before it; the messages before are left as they are. */
/** A message rebuilt for every request (the agent's glance at the page): never a cache point, never cached. */
function ephemeral(message: ModelMessage): boolean {
  const content = message.content;
  const first = Array.isArray(content) ? content[0] : content;
  const text = typeof first === 'string' ? first : first && 'text' in first ? String(first.text) : '';
  return message.role === 'user' && text.startsWith('<glance>');
}

function markTail(messages: ModelMessage[], options: Record<string, unknown>): ModelMessage[] {
  const out = [...messages];
  const end = out.length && ephemeral(out[out.length - 1]) ? out.length - 1 : out.length;
  for (let i = Math.max(0, end - 2); i < end; i++) out[i] = withOptions(out[i], options);
  return out;
}

/**
 * The request's system prompt and messages with the provider's cache marks. The text and the order never change; only
 * provider options are added. `key` names the conversation, for OpenAI's cache routing.
 */
export function cachedPrompt(
  kind: ProviderKind,
  modelName: string,
  system: string,
  messages: ModelMessage[],
  key?: string,
): CachedPrompt {
  switch (kind) {
    case 'anthropic':
      return {
        system: { role: 'system', content: system, providerOptions: ANTHROPIC_LONG },
        messages: markTail(messages, ANTHROPIC_SHORT),
      };
    case 'bedrock':
      if (!bedrockCaches(modelName)) return { system, messages };
      return {
        system: { role: 'system', content: system, providerOptions: BEDROCK_POINT },
        messages: markTail(messages, BEDROCK_POINT),
      };
    case 'openai':
      return key
        ? { system, messages, providerOptions: { openai: { promptCacheKey: cacheKeyOf(key) } } }
        : { system, messages };
    default:
      return { system, messages };
  }
}
