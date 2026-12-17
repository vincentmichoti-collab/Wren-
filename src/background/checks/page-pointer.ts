// The pointer: during a scripted click the page shows a cursor at the button and an outline around it with "Clicking
// «Next»", and the step running in the panel reads in the present tense; the model's screenshot shows neither; the
// click itself reaches the page once, as without the pointer. Captured images are kept in the report.
import { sendRaw } from '@src/browser-control';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { FIXTURE_PROVIDER, panel, scriptReplies, seedFixtureModel } from './panel-chat';

const FIXTURES = FIXTURE_ORIGIN;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the pointer shows, read in the extension's isolated world, where the border keeps its shadow root. */
async function pointerState(tabId: number): Promise<{ label: string; box: string; cursor: string; transform: string }> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const b = (globalThis as unknown as Record<string, { root?: ShadowRoot } | undefined>).__nanobrowserBorder;
      const root = b?.root;
      if (!root) return { label: '', box: '', cursor: '', transform: '' };
      const style = (selector: string) => (root.querySelector(selector) as HTMLElement | null)?.style;
      return {
        label: root.querySelector('.label')?.textContent ?? '',
        box: style('.box')?.opacity ?? '',
        cursor: style('.cursor')?.opacity ?? '',
        transform: style('.cursor')?.transform ?? '',
      };
    },
  });
  return result.result as { label: string; box: string; cursor: string; transform: string };
}

/** Runs a function in the page's own world. */
async function inPage<T>(tabId: number, func: () => T): Promise<T> {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func });
  return result.result as T;
}

/** Pixels of the pointer's clay colour (rgb 217 119 87) in a region of the image, given in CSS pixels. */
async function clayPixels(base64: string, region: Rect, cssWidth: number): Promise<number> {
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
  const scale = bitmap.width / cssWidth;
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const x = Math.max(0, Math.floor(region.x * scale));
  const y = Math.max(0, Math.floor(region.y * scale));
  const w = Math.min(bitmap.width - x, Math.ceil(region.width * scale));
  const h = Math.min(bitmap.height - y, Math.ceil(region.height * scale));
  const data = context.getImageData(x, y, w, h).data;
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    if (r > 175 && g > 85 && g < 160 && b > 50 && b < 130 && r - b > 70) count++;
  }
  return count;
}

/** The last image the fake model received. */
async function lastImageSent(): Promise<string | null> {
  const requests = JSON.stringify(await (await fetch(`${FIXTURES}/__llm/requests`)).json());
  const all = [...requests.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)];
  return all.at(-1)?.[1] ?? null;
}

async function until(read: () => Promise<boolean>, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await read()) return true;
    await sleep(50);
  }
  return false;
}

defineCheck({
  name: 'page-pointer',
  title: 'The pointer on the page',
  description:
    'A cursor and an outline with a label on the target of a scripted click, the live step in the panel, and neither in the model’s screenshot.',
  async run(args) {
    await seedFixtureModel();
    // {"borderOff": true}: the page border is switched off in Settings; the pointer must still show the action.
    if (args?.borderOff) {
      const stored = (await chrome.storage.local.get('nb.settings'))['nb.settings'] ?? {};
      await chrome.storage.local.set({ 'nb.settings': { ...stored, pageBorder: false } });
    }
    // A vision model, so the model's own screenshot is sent to it.
    await chrome.storage.local.set({
      'nb.providers': [
        { ...FIXTURE_PROVIDER, models: [{ name: 'fixture-model', overrides: { contextWindow: 32768, vision: true } }] },
      ],
    });
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/d-overlay.html`, active: true });
    await waitForLoad(page.id!);
    const view = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
      active: false,
    });
    await waitForLoad(view.id!);
    await sleep(600);
    const id = page.id!;
    const report: Record<string, unknown> = {};
    try {
      await scriptReplies([
        { toolCalls: [{ name: 'click', input: { target: { role: 'button', name: 'Next' } } }] },
        // The model "thinks" after the click, so the page can be looked at while the run still works.
        { toolCalls: [{ name: 'screenshot', input: {} }], delayMs: 2500 },
        { text: 'Clicked Next.', delayMs: 1500 },
      ]);
      await panel(id, 'type-send', { text: 'Click Next' });
      const button = await inPage(id, () => {
        const r = document.getElementById('next')!.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, cssWidth: innerWidth };
      });
      report.clicked = await until(
        async () =>
          (await inPage(id, () => (window as unknown as { clicks?: Record<string, number> }).clicks?.next ?? 0)) === 1,
      );
      // The panel names the step while it runs, or has just finished it.
      report.panelLine = (await panel(id, 'read')).transcript
        .split('\n')
        .find(l => /Click/.test(l))
        ?.trim();
      // The cursor's glide takes about 320 ms.
      await sleep(450);
      const state = await pointerState(id);
      report.pointer = state;
      report.label = state.label === 'Clicking «Next»';
      report.cursorShown = state.cursor === '1';
      report.boxShown = state.box === '1';
      // The cursor's tip is at the click point: the middle of the button.
      const match = /translate\((-?\d+)px, (-?\d+)px\)/.exec(state.transform);
      const tip = match ? { x: Number(match[1]) + 3, y: Number(match[2]) + 2 } : null;
      const centre = { x: button.x + button.width / 2, y: button.y + button.height / 2 };
      report.cursorOnTarget = !!tip && Math.abs(tip.x - centre.x) <= 2 && Math.abs(tip.y - centre.y) <= 2;
      // What a person sees: a capture taken outside the model's screenshot shows the pointer on the button.
      const { data } = await sendRaw<{ data: string }>(id, undefined, 'Page.captureScreenshot', { format: 'png' });
      report.withPointer = `data:image/png;base64,${data}`;
      const around = { x: button.x - 8, y: button.y - 8, width: button.width + 40, height: button.height + 40 };
      const seen = await clayPixels(data, around, button.cssWidth);
      report.pointerPixelsSeen = seen;
      report.pointerInCapture = seen > 40;
      // The model's screenshot, taken while the run still works, shows neither.
      await until(async () => (await lastImageSent()) !== null, 10_000);
      const sent = await lastImageSent();
      if (sent) {
        report.modelImage = `data:image/png;base64,${sent}`;
        const inImage = await clayPixels(sent, around, button.cssWidth);
        report.pointerPixelsInModelImage = inImage;
        report.absentFromScreenshot = inImage === 0;
      } else report.absentFromScreenshot = false;
      report.clickedOnce =
        (await inPage(id, () => (window as unknown as { clicks?: Record<string, number> }).clicks?.next ?? 0)) === 1;
      const failed = Object.entries(report).filter(([, v]) => v === false);
      if (failed.length || !report.label)
        throw new Error(`failed: ${JSON.stringify({ ...report, withPointer: '…', modelImage: '…' })}`);
      return report;
    } finally {
      for (const tab of [view, page]) await chrome.tabs.remove(tab.id!).catch(() => undefined);
    }
  },
});
