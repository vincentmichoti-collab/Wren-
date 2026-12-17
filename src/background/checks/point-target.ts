// Point targets: a vision model clicks what a screenshot shows but the outline cannot name. On a canvas grid (no
// element per cell, as in Google Sheets), the agent's session takes a screenshot and clicks cell C4 by its pixels; the
// click lands on that cell once, as a trusted event, and the receipt names the element it went to.
import { controllerReady } from '@src/extension/layer';
import { createAgentSession } from '@src/extension/agent-session';
import type { ScreenshotData } from '@src/browser-control';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { evaluate, sleep, waitForLoad } from './helpers';

defineCheck({
  name: 'point-target',
  title: 'Point targets click what a screenshot shows',
  description: 'A click at the pixels of cell C4 on a canvas grid lands on C4, once, as a trusted click.',
  async run() {
    const controller = await controllerReady;
    const session = createAgentSession(controller, {
      decideWrite: () => ({ decision: 'run', by: 'auto', canRemember: false }),
    });
    const tab = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/p-canvas.html`, active: true });
    try {
      await waitForLoad(tab.id!);
      await sleep(300);
      await session.share(tab.id!);
      const refused = await session.call('click', { target: { x: 10, y: 10 } });
      const shot = await session.call('screenshot', { tabId: tab.id });
      const scale = (shot.data as ScreenshotData).scale;
      // Cell C4: column 2 (200–300 px), row 3 (90–120 px) of the canvas at (60, 80) in CSS pixels.
      const css = { x: 60 + 250, y: 80 + 105 };
      const click = await session.call('click', { target: { x: css.x * scale, y: css.y * scale } });
      await sleep(200);
      const hits = await evaluate<Array<{ cell: string; trusted: boolean }>>(tab.id!, undefined, 'window.hits');
      const report = { scale, refusedBeforeShot: refused.error?.code, receipt: click.text.slice(0, 300), hits };
      if (refused.ok) throw new Error('a point target was accepted before any screenshot');
      if (!click.ok) throw new Error(`the point click failed: ${click.text}`);
      if (hits.length !== 1 || hits[0].cell !== 'C4' || !hits[0].trusted) {
        throw new Error(`expected one trusted click on C4: ${JSON.stringify(report)}`);
      }
      return report;
    } finally {
      await session.unshareTab(tab.id!).catch(() => undefined);
      await controller.closeSession(session);
      await chrome.tabs.remove(tab.id!).catch(() => undefined);
    }
  },
});
