// Loop speed: the same scripted tasks, timed by the run timer (`nb.runTimings`), so a change to the loop can be
// compared before and after on one machine. The fake model answers at once, so what is measured is Wren's own time:
// what it prepares before the first model call, how big each request is, and whether tools wait for the reply to end.
//  - chat: a plain chat message on a page tab; one reply with text.
//  - read: a question about a page; the reply starts two reads, then keeps streaming for TAIL_MS, as a model still
//    writing would, before it ends; then the answer.
// Each task runs REPEATS times in a fresh conversation; the report gives every run and the median.
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';
import { FIXTURE_ORIGIN } from '../fixtures-config';

const REPEATS = 3;
const TAIL_MS = 1_500;

interface Timing {
  totalMs: number;
  startupMs: number;
  turns: number;
  modelMs: number;
  toolMs: number;
  otherMs: number;
  tools: Array<{ tool: string; ms: number }>;
}

interface ModelRequest {
  messages?: unknown[];
  tools?: unknown[];
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function timeTask(message: string, replies: unknown[], answer: string) {
  await fetch(`${FIXTURE_ORIGIN}/__llm/reset`, { method: 'POST' });
  await chrome.storage.local.remove('nb.runTimings');
  await scriptReplies(replies);
  // The page stays the active tab of its window and the panel opens in a window of its own: a background tab's timers
  // are throttled, which would time Chrome's throttling rather than Wren.
  const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/g-writes.html`, active: true });
  await waitForLoad(page.id!);
  const view = (await chrome.windows.create({
    url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
    focused: true,
  }))!;
  try {
    await waitForLoad(view.tabs![0].id!);
    await sleep(600);
    await panel(page.id!, 'type-send', { text: message });
    await waitForText(page.id!, answer, 60_000);
    await sleep(400);
    const stored = (await chrome.storage.local.get('nb.runTimings'))['nb.runTimings'] as Timing[] | undefined;
    const timing = stored?.at(-1);
    if (!timing) throw new Error('no timing record was stored');
    const requests = (await (await fetch(`${FIXTURE_ORIGIN}/__llm/requests`)).json()) as ModelRequest[];
    const first = requests[0] ?? {};
    return {
      totalMs: Math.round(timing.totalMs),
      startupMs: Math.round(timing.startupMs),
      turns: timing.turns,
      modelMs: Math.round(timing.modelMs),
      toolMs: Math.round(timing.toolMs),
      otherMs: Math.round(timing.otherMs),
      tools: timing.tools.map(t => `${t.tool} ${Math.round(t.ms)} ms`),
      toolChars: JSON.stringify(first.tools ?? []).length,
      firstMessageChars: JSON.stringify(first.messages ?? []).length,
    };
  } finally {
    await chrome.windows.remove(view.id!).catch(() => undefined);
    await chrome.tabs.remove(page.id!).catch(() => undefined);
  }
}

defineCheck({
  name: 'loop-speed',
  title: 'Loop speed on scripted tasks',
  description: 'Times a chat message and a page question with the run timer, for before-and-after comparisons.',
  async run() {
    await seedFixtureModel();
    const tasks = {
      chat: () => timeTask('Write a two-line poem about wrens', [{ text: 'Small bird, loud song.' }], 'loud song'),
      read: () =>
        timeTask(
          'What wingspan code does the field guide give?',
          [
            {
              toolCalls: [
                { name: 'read_url', input: { url: `${FIXTURE_ORIGIN}/r-article.html` } },
                { name: 'snapshot', input: {} },
              ],
              tailMs: TAIL_MS,
            },
            { text: 'The code is WREN-4417.' },
          ],
          'WREN-4417.',
        ),
    };
    const report: Record<string, unknown> = {};
    for (const [name, task] of Object.entries(tasks)) {
      const runs = [];
      for (let i = 0; i < REPEATS; i++) runs.push(await task());
      report[name] = {
        median: {
          totalMs: median(runs.map(r => r.totalMs)),
          turns: median(runs.map(r => r.turns)),
          toolChars: runs[0].toolChars,
          firstMessageChars: runs[0].firstMessageChars,
        },
        runs,
      };
    }
    return report;
  },
});
