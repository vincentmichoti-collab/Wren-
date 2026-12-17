// Memory across runs, end to end in the product's agent: a scripted task on a fixture page finishes with outcome
// success and its actions are stored as a procedure for the site; a second conversation with a similar task gets the
// procedure as a hint in its system prompt. The agent's remember call opens the confirmation card, and the fact is kept
// only after the user presses Remember. Settings → Memory shows what is kept.
import type { ProfileItem, SiteMemories } from '@src/store/memory';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';

const SITE = new URL(FIXTURE_ORIGIN).host;

interface ModelRequest {
  messages: Array<{ role: string; content?: unknown }>;
}

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(v)?.slice(0, 600)}`);
    await sleep(200);
    v = await read();
  }
  return v;
}

const stored = async <T>(key: string, fallback: T): Promise<T> =>
  ((await chrome.storage.local.get(key))[key] as T | undefined) ?? fallback;

async function openOn(path: string): Promise<{ page: chrome.tabs.Tab; view: chrome.tabs.Tab }> {
  const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/${path}`, active: false });
  await waitForLoad(page.id!);
  const view = await chrome.tabs.create({ url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`), active: true });
  await waitForLoad(view.id!);
  await sleep(600);
  return { page, view };
}

defineCheck({
  name: 'memory',
  title: 'Memory across runs',
  description:
    'A successful task is stored as a procedure for its site and offered to a similar task; remember asks the user on a card.',
  async run() {
    await seedFixtureModel();
    await chrome.storage.local.remove(['nb.memory.sites', 'nb.memory.profile', 'nb.memory.switches']);
    const report: Record<string, unknown> = {};
    const opened: chrome.tabs.Tab[] = [];
    try {
      // 1. The first run: a click, a look, done(success).
      await scriptReplies([
        { toolCalls: [{ name: 'click', input: { target: { role: 'button', name: 'Add a row' } } }] },
        { toolCalls: [{ name: 'snapshot', input: {} }] },
        { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: 'Added a row.' } }] },
      ]);
      const first = await openOn('c-effects.html');
      opened.push(first.page, first.view);
      await panel(first.page.id!, 'type-send', { text: 'Add a row to the table' });
      await until(
        async () => (await panel(first.page.id!, 'read')).status,
        s => s === 'Done',
        'first run',
      );
      const sites = await until(
        () => stored<SiteMemories>('nb.memory.sites', {}),
        s => !!s[SITE]?.procedures.length,
        'procedure stored',
      );
      const procedure = sites[SITE].procedures[0];
      report.procedure = procedure;
      report.procedureStored =
        procedure.steps.some(s => s.action === 'click' && s.target === 'button «Add a row»') &&
        !JSON.stringify(procedure).match(/"ref"|backendNodeId|\[[a-z]\d+\]/);

      // 2. The second run, in another conversation: the procedure is in its system prompt; remember opens the card.
      await scriptReplies([
        { toolCalls: [{ name: 'remember', input: { fact: 'Likes tables with an extra row' } }] },
        { text: 'Remembered.' },
      ]);
      const second = await openOn('c-effects.html');
      opened.push(second.page, second.view);
      await panel(second.page.id!, 'type-send', { text: 'Add a row to this table again' });
      const card = await until(
        async () => (await panel(second.page.id!, 'read')).body,
        b => b.includes('Remember this about you?'),
        'remember card',
      );
      report.cardSaysPage = card.includes('the agent took this from a page');
      report.notKeptBeforeConfirm = (await stored<ProfileItem[]>('nb.memory.profile', [])).length === 0;
      await panel(second.page.id!, 'click', { label: 'Remember' });
      await waitForText(second.page.id!, 'Remembered.');
      const profile = await stored<ProfileItem[]>('nb.memory.profile', []);
      report.profile = profile;
      report.keptAfterConfirm = profile.some(p => p.text === 'Likes tables with an extra row' && p.source === 'page');

      const requests = (await (await fetch(`${FIXTURE_ORIGIN}/__llm/requests`)).json()) as ModelRequest[];
      const secondRun = requests.filter(r => JSON.stringify(r.messages).includes('Add a row to this table again'));
      const system = JSON.stringify(secondRun[0]?.messages.filter(m => m.role === 'system') ?? []);
      report.hintOffered =
        system.includes('## Memory') &&
        system.includes('Procedure for «Add a row to the table»') &&
        system.includes('Add a row');
      report.hintWrapped = system.includes(`page-content`) && system.includes(SITE);
      report.firstRunHadNoHint = !JSON.stringify(
        requests
          .find(r => JSON.stringify(r.messages).includes('Add a row to the table'))
          ?.messages.filter(m => m.role === 'system'),
      ).includes('Procedure for');
      report.image = await chrome.tabs.captureVisibleTab(second.view.windowId, { format: 'png' });
    } finally {
      for (const t of opened) await chrome.tabs.remove(t.id!).catch(() => undefined);
    }
    // What is kept, as Settings → Memory shows it.
    const settings = await chrome.tabs.create({ url: chrome.runtime.getURL('/options.html#memory'), active: true });
    try {
      await waitForLoad(settings.id!);
      await sleep(900);
      report.settingsImage = await chrome.tabs.captureVisibleTab(settings.windowId, { format: 'png' });
    } finally {
      await chrome.tabs.remove(settings.id!).catch(() => undefined);
      await chrome.storage.local.remove(['nb.memory.sites', 'nb.memory.profile']);
    }
    const failed = Object.entries(report).filter(([, v]) => v === false);
    if (failed.length) {
      throw new Error(`failed: ${JSON.stringify({ ...report, image: undefined, settingsImage: undefined })}`);
    }
    return report;
  },
});
