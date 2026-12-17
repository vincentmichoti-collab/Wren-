import { describe, expect, it, vi } from 'vitest';
import { judge, writeOf } from '../autonomy';
import type { AutonomyDeps } from '../autonomy';

const call = (toolName: string, input: Record<string, unknown>) => ({ toolCallId: 'c1', toolName, input });

function deps(over: Partial<AutonomyDeps> = {}): AutonomyDeps & { ask: ReturnType<typeof vi.fn> } {
  return {
    mode: () => 'ask',
    decide: mode => ({ decision: mode === 'auto' ? 'run' : 'ask', canRemember: true }),
    allowSite: vi.fn(async () => undefined),
    tabUrl: async () => 'https://app.example.com/inbox',
    ask: vi.fn(async () => 'allow' as const),
    ...over,
  } as AutonomyDeps & { ask: ReturnType<typeof vi.fn> };
}

describe('autonomy for fast tools', () => {
  it('treats reads as reads', () => {
    expect(writeOf(call('fetch', { url: 'https://api.example.com/x' }))).toBeNull();
    expect(writeOf(call('page_js', { code: 'return document.title' }), 'https://a.com')).toBeNull();
    expect(writeOf(call('search', { query: 'x' }))).toBeNull();
  });

  it('sees writes', () => {
    expect(writeOf(call('fetch', { url: 'https://api.example.com/x', method: 'POST' }))?.site).toBe('api.example.com');
    expect(
      writeOf(call('page_js', { code: `document.querySelector('[aria-label="Send"]').click()` }), 'https://a.com')
        ?.site,
    ).toBe('a.com');
    // Opening an email row or a link is a read.
    expect(writeOf(call('page_js', { code: 'document.querySelector("tr.zA").click()' }), 'https://a.com')).toBeNull();
    expect(
      writeOf(call('page_js', { code: 'await fetch("/api", { method: "DELETE" })' }), 'https://a.com'),
    ).not.toBeNull();
  });

  it('asks in Ask mode and runs in Auto mode', async () => {
    const d = deps();
    expect(await judge(call('fetch', { url: 'https://api.example.com/x', method: 'POST' }), d)).toBeUndefined();
    expect(d.ask).toHaveBeenCalledOnce();
    const auto = deps({ mode: () => 'auto' });
    expect(await judge(call('fetch', { url: 'https://api.example.com/x', method: 'POST' }), auto)).toBeUndefined();
    expect(auto.ask).not.toHaveBeenCalled();
  });

  it('refuses when the user declines, and remembers Always allow', async () => {
    const no = deps({ ask: vi.fn(async () => 'deny' as const) });
    expect(await judge(call('page_js', { code: 'x.requestSubmit()' }), no)).toMatch(/declined/);
    const always = deps({ ask: vi.fn(async () => 'always' as const) });
    await judge(call('page_js', { code: 'x.requestSubmit()' }), always);
    expect(always.allowSite).toHaveBeenCalledWith('app.example.com');
  });

  it('leaves payments to the user in every mode', async () => {
    const auto = deps({ mode: () => 'auto' });
    expect(await judge(call('fetch', { url: 'https://shop.com/checkout', method: 'POST' }), auto)).toMatch(/payment/);
    expect(auto.ask).not.toHaveBeenCalled();
  });
});
