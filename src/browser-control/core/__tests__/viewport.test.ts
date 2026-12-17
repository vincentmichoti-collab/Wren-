import { describe, expect, it } from 'vitest';
import { ensureViewport, newViewportState } from '../viewport';
import type { CdpPort } from '../ports';

/** A CDP stand-in: the viewport size and visibility the test sets, and the commands sent. */
function fakeCdp(page: { width: number; height: number; visible: boolean }) {
  const sent: string[] = [];
  let override: { width: number; height: number } | null = null;
  const cdp = {
    async send(_s: unknown, method: string, params?: Record<string, number>) {
      sent.push(method);
      if (method === 'Page.getLayoutMetrics') {
        const size = override ?? page;
        return { cssVisualViewport: { clientWidth: size.width, clientHeight: size.height } };
      }
      if (method === 'Emulation.setDeviceMetricsOverride') override = { width: params!.width, height: params!.height };
      if (method === 'Emulation.clearDeviceMetricsOverride') override = null;
      if (method === 'Runtime.evaluate') return { result: { value: page.visible ? 'visible' : 'hidden' } };
      return {};
    },
  } as unknown as CdpPort;
  return { cdp, sent };
}

describe('a viewport for windows that are not drawn', () => {
  it('leaves a drawn page alone and remembers its size', async () => {
    const { cdp, sent } = fakeCdp({ width: 1400, height: 900, visible: true });
    const state = newViewportState();
    expect(await ensureViewport(cdp, state)).toBeNull();
    expect(sent).toEqual(['Page.getLayoutMetrics']);
    expect(state.lastReal).toEqual({ width: 1400, height: 900 });
  });

  it('emulates the last real size while minimized, and takes it off once the page is shown', async () => {
    const page = { width: 1400, height: 900, visible: true };
    const { cdp, sent } = fakeCdp(page);
    const state = newViewportState();
    await ensureViewport(cdp, state);
    Object.assign(page, { width: 0, height: 0, visible: false });
    expect(await ensureViewport(cdp, state)).toMatch(/1400×900/);
    expect(state.overridden).toBe(true);
    sent.length = 0;
    await ensureViewport(cdp, state);
    expect(sent).toEqual(['Runtime.evaluate']);
    Object.assign(page, { width: 1300, height: 800, visible: true });
    await ensureViewport(cdp, state);
    expect(state.overridden).toBe(false);
    expect(state.lastReal).toEqual({ width: 1300, height: 800 });
  });
});

describe('arguments models often write', async () => {
  const { normalizeArgs } = await import('../controller');
  it('takes a ref without the brackets the observation prints, and a ref target without its hints', () => {
    expect(normalizeArgs({ scope: '[dll2]', target: { ref: '[e4]', role: 'link', name: 'x' } })).toEqual({
      scope: 'dll2',
      target: { ref: 'e4' },
    });
    expect(normalizeArgs({ target: { role: 'link', name: 'Next' } })).toEqual({
      target: { role: 'link', name: 'Next' },
    });
  });

  it('takes expect written as plain words: an address part as the URL, a description left out', () => {
    expect(normalizeArgs({ url: 'u', expect: 'microsoft/playwright/releases' })).toEqual({
      url: 'u',
      expect: { url: 'microsoft/playwright/releases' },
    });
    expect(normalizeArgs({ url: 'u', expect: 'the repository page' })).toEqual({ url: 'u' });
    expect(normalizeArgs({ url: 'u', expect: { text: 'Done' } })).toEqual({ url: 'u', expect: { text: 'Done' } });
  });
});
