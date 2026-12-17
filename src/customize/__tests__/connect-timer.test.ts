import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectWithin } from '../mcp';

describe('the connect timer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('gives up on a server that does not answer', async () => {
    const result = connectWithin(new Promise(() => undefined), 20_000, 'Connecting', { authorizing: false });
    const caught = result.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(await caught).toBe('Connecting took longer than 20s.');
  });

  it('waits while the sign-in window is open, then restarts the clock', async () => {
    const auth: { authorizing: boolean; onAuthorizing?: () => void } = { authorizing: false };
    let finish!: (v: string) => void;
    const result = connectWithin(new Promise<string>(r => (finish = r)), 20_000, 'Connecting', auth);
    let settled = false;
    void result.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    auth.authorizing = true;
    auth.onAuthorizing?.();
    // The user takes two minutes to choose an account: nothing times out.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(settled).toBe(false);
    auth.authorizing = false;
    auth.onAuthorizing?.();
    finish('connected');
    expect(await result).toBe('connected');
  });
});
