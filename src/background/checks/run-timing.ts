// Run timing, end to end: a scripted task runs in the product's agent, and its timing record is stored with the turns,
// the model time and the tool time, so before-and-after speed changes can be compared from real runs.
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';
import { FIXTURE_ORIGIN } from '../fixtures-config';

defineCheck({
  name: 'run-timing',
  title: 'Run timing is recorded for a real run',
  description: 'One scripted task leaves a timing record with its turns, model time and tool time.',
  async run() {
    await seedFixtureModel();
    await chrome.storage.local.remove('nb.runTimings');
    await scriptReplies([{ toolCalls: [{ name: 'snapshot', input: {} }] }, { text: 'Timed.' }]);
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/g-writes.html`, active: false });
    await waitForLoad(page.id!);
    const view = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
      active: true,
    });
    try {
      await waitForLoad(view.id!);
      await sleep(600);
      await panel(page.id!, 'type-send', { text: 'Take a snapshot' });
      await waitForText(page.id!, 'Timed.');
      await sleep(400);
      const stored = (await chrome.storage.local.get('nb.runTimings'))['nb.runTimings'] as Array<
        Record<string, number>
      >;
      const last = stored?.[stored.length - 1];
      if (!last) throw new Error('no timing record was stored for the run');
      if (last.turns < 2) throw new Error(`expected at least two turns, got ${last.turns}`);
      if (!(last.totalMs > 0) || !(last.modelMs >= 0)) throw new Error(`implausible timing: ${JSON.stringify(last)}`);
      return { timing: last };
    } finally {
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
  },
});
