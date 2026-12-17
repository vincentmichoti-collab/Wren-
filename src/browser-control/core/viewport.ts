// A tab whose window is minimized, or not drawn because another app covers it, has a viewport of zero size: every
// element then measures as outside the visible part, clicks fail with NOT_VISIBLE and observations list almost nothing.
// Before a tool works on such a tab, the layer gives the page a real viewport with Emulation.setDeviceMetricsOverride
// (the tab's last real size, else 1280×800), without moving the user's window. Once the window is visible again the
// override is taken off, so the page follows the window's own size.
import type { CdpPort } from './ports';

export const FALLBACK_VIEWPORT = { width: 1280, height: 800 };
/** Below this, the viewport counts as not drawn. */
const MIN_SIDE = 2;

export interface ViewportState {
  /** The last size seen while the window was drawn. */
  lastReal: { width: number; height: number } | null;
  /** Whether this layer set the override now in force. */
  overridden: boolean;
}

export function newViewportState(): ViewportState {
  return { lastReal: null, overridden: false };
}

async function measure(cdp: CdpPort): Promise<{ width: number; height: number }> {
  const m = await cdp.send<{ cssVisualViewport?: { clientWidth: number; clientHeight: number } }>(
    undefined,
    'Page.getLayoutMetrics',
  );
  return { width: m.cssVisualViewport?.clientWidth ?? 0, height: m.cssVisualViewport?.clientHeight ?? 0 };
}

const drawn = (size: { width: number; height: number }) => size.width >= MIN_SIDE && size.height >= MIN_SIDE;

/** Makes sure the page has a viewport to lay out in; returns a note when it had to emulate one. */
export async function ensureViewport(cdp: CdpPort, state: ViewportState): Promise<string | null> {
  if (state.overridden) {
    // Kept while Chrome still reports the page hidden (minimized or covered); taken off once it is shown, so the page
    // is not laid out again on every call. A read of the page's state, not a change to it.
    const shown = await cdp
      .send<{ result?: { value?: unknown } }>(undefined, 'Runtime.evaluate', {
        expression: 'document.visibilityState',
        returnByValue: true,
      })
      .then(r => r.result?.value === 'visible')
      .catch(() => false);
    if (!shown) return null;
    await cdp.send(undefined, 'Emulation.clearDeviceMetricsOverride');
    state.overridden = false;
  }
  const size = await measure(cdp);
  if (drawn(size)) {
    state.lastReal = size;
    return null;
  }
  const use = state.lastReal ?? FALLBACK_VIEWPORT;
  await cdp.send(undefined, 'Emulation.setDeviceMetricsOverride', {
    width: Math.round(use.width),
    height: Math.round(use.height),
    deviceScaleFactor: 0,
    mobile: false,
  });
  state.overridden = true;
  return `the tab's window is not drawn (minimized or covered), so the page is laid out at ${Math.round(use.width)}×${Math.round(use.height)}`;
}
