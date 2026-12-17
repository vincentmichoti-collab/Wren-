import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { bedrockCaches, cachedPrompt, cacheKeyOf } from '../cache';
import { mergeOptions } from '../stream';

const messages: ModelMessage[] = [
  { role: 'user', content: 'first' },
  { role: 'assistant', content: 'reply' },
  { role: 'user', content: 'header' },
];

const optionsOf = (m: ModelMessage) => (m as { providerOptions?: Record<string, unknown> }).providerOptions;

describe('cachedPrompt', () => {
  it('puts Anthropic breakpoints on the system block (an hour) and on the two newest messages only', () => {
    const p = cachedPrompt('anthropic', 'claude-x', 'sys', messages);
    expect(p.system).toEqual({
      role: 'system',
      content: 'sys',
      providerOptions: { anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } },
    });
    expect(optionsOf(p.messages[0])).toBeUndefined();
    expect(optionsOf(p.messages[1])).toEqual({ anthropic: { cacheControl: { type: 'ephemeral' } } });
    expect(optionsOf(p.messages[2])).toEqual({ anthropic: { cacheControl: { type: 'ephemeral' } } });
  });

  it('never changes the text or the order, and does not touch the messages it was given', () => {
    const p = cachedPrompt('anthropic', 'claude-x', 'sys', messages);
    expect(p.messages.map(m => m.content)).toEqual(['first', 'reply', 'header']);
    expect(optionsOf(messages[2])).toBeUndefined();
  });

  it('keeps options a message already had', () => {
    const own: ModelMessage[] = [
      { role: 'assistant', content: 'x', providerOptions: { google: { thoughtSignature: 's' } } } as ModelMessage,
    ];
    const p = cachedPrompt('anthropic', 'claude-x', 'sys', own);
    expect(optionsOf(p.messages[0])).toEqual({
      google: { thoughtSignature: 's' },
      anthropic: { cacheControl: { type: 'ephemeral' } },
    });
  });

  it('gives Bedrock cache points for Claude models only', () => {
    expect(bedrockCaches('us.anthropic.claude-sonnet-5-5')).toBe(true);
    expect(bedrockCaches('amazon.nova-pro-v1:0')).toBe(false);
    const claude = cachedPrompt('bedrock', 'anthropic.claude-x', 'sys', messages);
    expect(claude.system).toMatchObject({ providerOptions: { bedrock: { cachePoint: { type: 'default' } } } });
    expect(optionsOf(claude.messages[2])).toEqual({ bedrock: { cachePoint: { type: 'default' } } });
    expect(cachedPrompt('bedrock', 'amazon.nova-pro-v1:0', 'sys', messages)).toEqual({ system: 'sys', messages });
  });

  it('routes OpenAI by a key made from the conversation, not the conversation id itself', () => {
    const p = cachedPrompt('openai', 'gpt-x', 'sys', messages, 'conv-123');
    const key = (p.providerOptions?.openai as { promptCacheKey: string }).promptCacheKey;
    expect(key).toBe(cacheKeyOf('conv-123'));
    expect(key).not.toContain('conv-123');
    expect(cacheKeyOf('conv-123')).toBe(key);
    expect(cacheKeyOf('conv-124')).not.toBe(key);
    expect(p.messages).toBe(messages);
  });

  it('leaves Gemini and OpenAI-compatible servers as they are', () => {
    expect(cachedPrompt('gemini', 'g', 'sys', messages, 'c')).toEqual({ system: 'sys', messages });
    expect(cachedPrompt('ollama', 'q', 'sys', messages, 'c')).toEqual({ system: 'sys', messages });
  });
});

describe('mergeOptions', () => {
  it('merges per provider', () => {
    expect(mergeOptions({ openai: { store: false } }, { openai: { promptCacheKey: 'k' } })).toEqual({
      openai: { store: false, promptCacheKey: 'k' },
    });
    const base = { openai: { store: false } };
    expect(mergeOptions(base, undefined)).toBe(base);
  });
});
