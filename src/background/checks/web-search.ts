// Web search and research, end to end in the product's agent, against the fixture server's fake search provider:
//  - with a provider and key set, the run offers web_search and research; web_search runs its queries at once and the
//    results reach the model inside the page-content boundary;
//  - research runs one worker per question: each searches, reads the result pages without a tab and has a model write
//    a summary, and only the summaries reach the main conversation;
//  - the search key goes only to the search provider, never to the model;
//  - without a key the tools are not offered, and a plain chat message takes no snapshot (the front door).
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { listRuns } from '@src/store/conversations';

const SEARCH_KEY = 'fixture-search-key';

interface ModelRequest {
  messages: Array<{ role: string; content?: unknown }>;
  tools?: Array<{ function?: { name?: string } }>;
}

async function modelRequests(): Promise<ModelRequest[]> {
  return (await (await fetch(`${FIXTURE_ORIGIN}/__llm/requests`)).json()) as ModelRequest[];
}

const toolNames = (r: ModelRequest | undefined) => (r?.tools ?? []).map(t => t.function?.name ?? '');
const toolTexts = (r: ModelRequest | undefined) =>
  (r?.messages ?? [])
    .filter(m => m.role === 'tool')
    .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));

/**
 * Waits until no run is still working (at most 20 s): a run an earlier check left going, still waiting on a slow
 * scripted reply, would otherwise take this check's scripted replies with its next turns.
 */
async function quiet(): Promise<void> {
  const end = Date.now() + 20_000;
  while (Date.now() < end && (await listRuns()).some(r => r.status === 'running')) await sleep(250);
}

defineCheck({
  name: 'web-search',
  title: 'Web search and research with a search key',
  description: 'web_search and research run against a fake provider; the key reaches only the provider.',
  async run() {
    await quiet();
    await seedFixtureModel();
    await fetch(`${FIXTURE_ORIGIN}/__search/reset`, { method: 'POST' });
    const stored = (await chrome.storage.local.get('nb.settings'))['nb.settings'] ?? {};
    await chrome.storage.local.set({
      'nb.settings': { ...stored, fastModel: null },
      'nb.search': { provider: 'perplexity', baseUrls: { perplexity: `${FIXTURE_ORIGIN}/__search` } },
      'nb.searchKeys': { perplexity: SEARCH_KEY },
    });
    await scriptReplies([
      { toolCalls: [{ name: 'web_search', input: { queries: ['wren facts', 'robin facts'] } }] },
      { toolCalls: [{ name: 'research', input: { questions: ['What do wrens eat?', 'When do robins sing?'] } }] },
      // The two research workers' summaries, written by the same fake model, in either order.
      { text: 'Insects and spiders [1].' },
      { text: 'Insects and spiders [1].' },
      { text: 'Searched and researched.' },
      // The second run, without a key: plain chat.
      { text: 'Hello there.' },
    ]);
    const report: Record<string, unknown> = {};
    const view = await chrome.tabs.create({ url: chrome.runtime.getURL('/sidepanel.html'), active: true });
    try {
      await waitForLoad(view.id!);
      await sleep(600);
      await panel(view.id!, 'type-send', { text: 'Find out what wrens eat and when robins sing' });
      await waitForText(view.id!, 'Searched and researched.', 30_000).catch(async (error: Error) => {
        // What the fake model received, to tell a missing tool from a reply taken by another request.
        const seen = (await modelRequests()).map(r => ({
          tools: toolNames(r).length,
          last: JSON.stringify(r.messages.at(-1)).slice(0, 200),
        }));
        throw new Error(`${error.message}\nrequests: ${JSON.stringify(seen)}`);
      });
      // Only this check's requests: a run an earlier check left may still be talking to the fake model.
      const requests = (await modelRequests()).filter(r => /wrens eat|robins sing/.test(JSON.stringify(r.messages)));
      const main = requests.filter(r => (r.tools ?? []).length > 0);
      report.tools = toolNames(main[0]);
      if (!toolNames(main[0]).includes('web_search') || !toolNames(main[0]).includes('research')) {
        throw new Error(`the run did not offer the search tools: ${toolNames(main[0]).join(', ')}`);
      }
      const [found, researched] = toolTexts(main[main.length - 1]);
      report.webSearch = found?.slice(0, 600);
      report.research = researched?.slice(0, 900);
      if (!found?.includes('## wren facts') || !found.includes('## robin facts') || !found.includes('/r-robin.html')) {
        throw new Error(`web_search did not return both queries' results: ${found}`);
      }
      if (!found.includes('<<<page-content')) throw new Error('search results were not inside the page boundary');
      if (!researched?.includes('2 answered') || !researched.includes('Insects and spiders')) {
        throw new Error(`research did not return two summaries: ${researched}`);
      }
      if (!researched.includes(`Sources: [1] ${FIXTURE_ORIGIN}/r-article.html`)) {
        throw new Error(`research did not name its sources: ${researched}`);
      }
      // The workers' summaries were written from the pages they read without a tab.
      const helper = requests.filter(r => !(r.tools ?? []).length);
      report.workerCalls = helper.length;
      if (helper.length !== 2) throw new Error(`expected two worker summaries, got ${helper.length}`);
      if (!JSON.stringify(helper).includes('WREN-4417')) throw new Error('a worker did not read the article');
      if (JSON.stringify(requests).includes(SEARCH_KEY)) throw new Error('the search key reached the model');
      const searches = (await (await fetch(`${FIXTURE_ORIGIN}/__search/requests`)).json()) as Array<{
        query: string;
        keyed: boolean;
        credentials: string;
      }>;
      report.searches = searches;
      if (searches.length !== 4 || !searches.every(s => s.keyed && s.credentials === 'none')) {
        throw new Error(`expected four keyed searches without cookies: ${JSON.stringify(searches)}`);
      }
      const tabs = await chrome.tabs.query({});
      if (tabs.some(t => t.url?.includes('r-article') || t.url?.includes('r-robin'))) {
        throw new Error('research opened a tab');
      }

      // Without a key: no search tools, and the front door answers plain chat with no snapshot.
      await chrome.storage.local.set({ 'nb.searchKeys': {} });
      const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/g-writes.html`, active: false });
      await waitForLoad(page.id!);
      const bound = await chrome.tabs.create({
        url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
        active: true,
      });
      try {
        await waitForLoad(bound.id!);
        await sleep(600);
        await panel(page.id!, 'type-send', { text: 'hello' });
        await waitForText(page.id!, 'Hello there.');
        const last = (await modelRequests()).filter(r => JSON.stringify(r.messages).includes('hello')).at(-1);
        report.chatTools = toolNames(last).length;
        if (toolNames(last).includes('web_search')) throw new Error('web_search was offered without a key');
        const sent = JSON.stringify(last?.messages ?? []);
        report.chatSent = sent.slice(0, 400);
        if (/\[e\d+\]/.test(sent)) throw new Error('plain chat took a snapshot');
      } finally {
        await chrome.tabs.remove(bound.id!).catch(() => undefined);
        await chrome.tabs.remove(page.id!).catch(() => undefined);
      }
    } finally {
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.storage.local.remove(['nb.search', 'nb.searchKeys']);
    }
    // The Settings card, as the user sees it.
    const settings = await chrome.tabs.create({ url: chrome.runtime.getURL('/options.html#providers'), active: true });
    try {
      await waitForLoad(settings.id!);
      await sleep(900);
      report.image = await chrome.tabs.captureVisibleTab(settings.windowId, { format: 'png' });
    } finally {
      await chrome.tabs.remove(settings.id!).catch(() => undefined);
    }
    return report;
  },
});
