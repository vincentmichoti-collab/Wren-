// The Connectors page, as a person sees it: one page with what is connected first and what can be added below, with no
// Yours/Discover switch, filters or sort to learn. The check opens Settings → Customize → Connectors and returns the
// screenshot for a person to look at; reading the page's text needs a script permission this build does not grant.
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';

defineCheck({
  name: 'connectors-page',
  title: 'Connectors: one page, connected first',
  description: 'Settings → Customize → Connectors, captured for review.',
  async run() {
    const tab = await chrome.tabs.create({
      url: chrome.runtime.getURL('/options.html#customize?tab=connectors'),
      active: true,
    });
    try {
      await waitForLoad(tab.id!);
      await sleep(1500);
      const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      return { image };
    } finally {
      await chrome.tabs.remove(tab.id!).catch(() => undefined);
    }
  },
});
