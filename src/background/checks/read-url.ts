// Fetch-first reading, end to end in the product's agent: read_url reads a public page without a tab, a site that
// shows a bot check is learned as needing the browser, and the next read of that site is sent to a tab without any
// request. Settings → Data lists what was learned.
import { FIXTURE_ORIGIN, FIXTURE_PORT } from '../fixtures-config';
import { defineCheck } from './registry';
import { countOf, readRequests, resetRequests, sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel } from './panel-chat';

const MAIN = `${FIXTURE_ORIGIN}`;
const OTHER = `http://127.0.0.1:${FIXTURE_PORT}`;

interface ModelRequest {
  messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>;
}

/** The tool results the fake model received in its last request, oldest first. */
async function toolResults(): Promise<string[]> {
  const requests = (await (await fetch(`${MAIN}/__llm/requests`)).json()) as ModelRequest[];
  const last = requests[requests.length - 1];
  return (last?.messages ?? [])
    .filter(m => m.role === 'tool')
    .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
}

defineCheck({
  name: 'read-url',
  title: 'Fetch-first reading and the site store',
  description: 'read_url reads a public page without a tab; a bot check is learned; the next read makes no request.',
  async run() {
    await seedFixtureModel();
    await resetRequests();
    await chrome.storage.local.remove('nb.siteRoutes');
    await scriptReplies([
      {
        toolCalls: [
          { name: 'read_url', input: { url: `${MAIN}/r-article.html` } },
          { name: 'read_url', input: { url: `${OTHER}/r-challenge.html` } },
        ],
      },
      { toolCalls: [{ name: 'read_url', input: { url: `${OTHER}/r-challenge.html?again=1` } }] },
      { text: 'Read it.' },
    ]);
    const view = await chrome.tabs.create({ url: chrome.runtime.getURL('/sidepanel.html'), active: true });
    const report: Record<string, unknown> = {};
    try {
      await waitForLoad(view.id!);
      await sleep(600);
      await panel(view.id!, 'type-send', { text: 'What does the field guide say about wrens?' });
      const end = Date.now() + 20_000;
      while (Date.now() < end && !(await panel(view.id!, 'read')).transcript.includes('Read it.')) await sleep(200);
      const results = await toolResults();
      report.results = results.map(r => r.slice(0, 300));
      const [article, challenge, again] = results;
      // A fresh read says so; a page another check read within the last 10 minutes comes from read_url's short cache.
      const readPlain = /read without a tab or cookies|from the text read a moment ago/.test(article ?? '');
      if (!article?.includes('WREN-4417') || !readPlain) {
        throw new Error(`the article was not read: ${article}`);
      }
      if (article.includes('© Fixture press')) throw new Error('the footer was not left out');
      if (!challenge?.includes('NEEDS_TAB') || !challenge.includes('bot check')) {
        throw new Error(`the bot check was not recognised: ${challenge}`);
      }
      if (!again?.includes('Nothing was requested')) throw new Error(`the second read was not routed: ${again}`);
      const counters = await readRequests();
      report.articleGets = countOf(counters, 'GET', '/r-article.html');
      report.challengeGets = countOf(counters, 'GET', '/r-challenge.html');
      if (report.challengeGets !== 1) throw new Error(`the challenge page was requested ${report.challengeGets} times`);
      const stored = (await chrome.storage.local.get('nb.siteRoutes'))['nb.siteRoutes'] as Record<string, unknown>;
      report.store = stored;
      const tabs = await chrome.tabs.query({});
      report.tabsOpened = tabs.filter(t => t.url?.includes('r-article') || t.url?.includes('r-challenge')).length;
      if (report.tabsOpened !== 0) throw new Error('read_url opened a tab');
    } finally {
      await chrome.tabs.remove(view.id!).catch(() => undefined);
    }
    // What was learned, as Settings shows it.
    const settings = await chrome.tabs.create({ url: chrome.runtime.getURL('/options.html#data'), active: true });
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
