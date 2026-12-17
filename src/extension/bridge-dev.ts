// The worker's answers to the bridge's developer tools (src/bridge/dev.ts): runs a task through the RunManager and
// reads back what it did. Nothing here returns a key, a token or connector secrets.
import { transcript } from '@src/bridge/dev';
import { activeBranch, getConversation, getRun } from '@src/store/conversations';
import { providersStorage, settingsStorage } from '@src/store/settings';
import { customizeStorage, statusStorage } from '@src/customize/store';
import { runTimingsStorage, timingLine } from './timing';
import type { RunManager } from './run-manager';
import type { DevAnswer } from '@src/bridge';
import { isStartUrl } from '@src/store/shortcuts';

const DEFAULT_WAIT_S = 240;
const MAX_WAIT_S = 840;

type Answer = DevAnswer;

function seconds(value: unknown, fallback: number): number {
  return Number.isInteger(value) ? Math.min(Math.max(value as number, 0), MAX_WAIT_S) : fallback;
}

/** A run's state, trace, waiting cards and timing, as one text. */
async function report(runs: RunManager, conversationId: string, full: boolean): Promise<Answer> {
  const conversation = await getConversation(conversationId);
  if (!conversation) return { text: `No conversation ${conversationId}.`, isError: true };
  const run = await getRun(conversationId);
  const running = runs.isRunning(conversationId);
  const prompts = runs.promptsOf(conversationId);
  const timings = (await runTimingsStorage.get().catch(() => [])).filter(t => t.conversationId === conversationId);
  const lines = [
    `conversation_id: ${conversationId}`,
    `status: ${running ? 'running' : (run?.status ?? 'idle')}${run?.outcome ? ` · outcome ${run.outcome}` : ''}${
      run?.reason ? ` · ${run.reason}` : ''
    }${run ? ` · ${run.turns} turns` : ''}`,
    `tabs: ${conversation.tabs.join(', ') || 'none'}`,
  ];
  if (prompts.length) {
    lines.push(
      `WAITING FOR THE USER in Wren's side panel on that tab: ${prompts
        .map(p => `${p.kind} ${JSON.stringify(p.data).slice(0, 300)}`)
        .join(' | ')}`,
    );
  }
  const last = timings.at(-1);
  if (last) lines.push(timingLine(last));
  if (run?.usage)
    lines.push(
      `tokens: input ${run.usage.input} · output ${run.usage.output} · cache read ${run.usage.cacheRead} · cache write ${run.usage.cacheWrite}`,
    );
  lines.push('', '--- trace ---', transcript(await activeBranch(conversationId), { full }));
  return { text: lines.join('\n'), isError: false };
}

async function status(runs: RunManager): Promise<Answer> {
  const [settings, providers, customize, connectorStatus, timings] = await Promise.all([
    settingsStorage.get(),
    providersStorage.get(),
    customizeStorage.get(),
    statusStorage.get(),
    runTimingsStorage.get().catch(() => []),
  ]);
  const manifest = chrome.runtime.getManifest();
  const lines = [
    `Wren ${manifest.version} · extension ${chrome.runtime.id}`,
    `model: ${JSON.stringify(settings.defaultModel)} · fast model: ${JSON.stringify(settings.fastModel)} · point locator: ${JSON.stringify(settings.locatorModel ?? null)}`,
    `providers: ${providers.map(p => `${p.name} (${p.kind}, id ${p.id}, ${p.models.length} models)`).join(', ') || 'none'}`,
    `connectors: ${
      customize.connectors
        .map(c => {
          const s = connectorStatus[c.id];
          return `${c.name} [${c.enabled ? 'on' : 'off'}${s ? `, ${s.state}${s.error ? `: ${s.error}` : ''}` : ''}, ${c.tools.length} tools]`;
        })
        .join('; ') || 'none'
    }`,
    `skills: ${customize.skills.map(s => s.name).join(', ') || 'none'} · plugins: ${
      customize.plugins.map(p => p.name).join(', ') || 'none'
    }`,
    `running: ${runs.runningConversations().join(', ') || 'nothing'}`,
    ...timings.slice(-3).map(timingLine),
  ];
  return { text: lines.join('\n'), isError: false };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Waits for a tab to finish loading, up to 15 s. */
async function loaded(tabId: number): Promise<void> {
  for (let i = 0; i < 150; i++) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.status === 'complete') return;
    await sleep(100);
  }
}

/** wren_open_ui: the side panel for a page tab, or Settings, opened in a tab of its own. */
async function openUi(args: Record<string, unknown>): Promise<Answer> {
  if (args.page === 'options') {
    const section = typeof args.section === 'string' ? args.section.replace(/[^\w/-]/g, '') : '';
    const tab = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/options.html${section ? `#${section}` : ''}`),
    });
    await loaded(tab.id!);
    await sleep(800);
    return { text: `Settings opened in tab ${tab.id}. Use wren_ui with page "options".`, isError: false };
  }
  let pageTab = Number.isInteger(args.tab_id) ? (args.tab_id as number) : undefined;
  if (pageTab === undefined) {
    const url = typeof args.url === 'string' ? args.url : '';
    if (url && !isStartUrl(url)) return { text: `${url} is not an http(s) address.`, isError: true };
    const made = await chrome.tabs.create({ url: url || 'about:blank', active: false });
    pageTab = made.id!;
    await loaded(pageTab);
  }
  const panel = await chrome.tabs.create({
    url: chrome.runtime.getURL(`/sidepanel.html#tab=${pageTab}`),
    active: true,
  });
  await loaded(panel.id!);
  await sleep(800);
  return {
    text: `The side panel for page tab ${pageTab} opened in tab ${panel.id}. Use wren_ui with page "panel" and tab_id ${pageTab}; wren_capture with tab_id ${panel.id} to see the panel, ${pageTab} to see the page.`,
    isError: false,
  };
}

/** wren_ui: one operation on a Wren screen, through its hook (src/side-panel/test-hook.ts). */
async function driveUi(args: Record<string, unknown>): Promise<Answer> {
  const message: Record<string, unknown> = { nbTest: args.page === 'options' ? 'options' : 'panel', op: args.op };
  if (Number.isInteger(args.tab_id)) message.tabId = args.tab_id;
  for (const key of ['label', 'text', 'value', 'key', 'submit', 'nth'] as const)
    if (args[key] !== undefined) message[key] = args[key];
  let answer: Record<string, unknown> | undefined;
  try {
    answer = await chrome.runtime.sendMessage(message);
  } catch (error) {
    return {
      text: `No Wren screen answered (${String((error as Error)?.message ?? error)}). Open it with wren_open_ui first.`,
      isError: true,
    };
  }
  if (!answer)
    return {
      text: 'No Wren screen answered. Open it with wren_open_ui first (panel: pass the page tab).',
      isError: true,
    };
  // A screen's whole text can be long: the start is enough to find what to do next.
  if (typeof answer.body === 'string' && answer.body.length > 8_000) answer.body = `${answer.body.slice(0, 8_000)}…`;
  if (typeof answer.transcript === 'string' && answer.transcript.length > 8_000) {
    answer.transcript = `…${answer.transcript.slice(-8_000)}`;
  }
  return { text: JSON.stringify(answer, null, 1), isError: answer.ok === false };
}

/** wren_capture: the tab as the user sees it, overlays included. */
async function capture(args: Record<string, unknown>): Promise<Answer> {
  const tab = await chrome.tabs.get(Number(args.tab_id)).catch(() => null);
  if (!tab?.id) return { text: `No tab ${String(args.tab_id)}.`, isError: true };
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  await chrome.tabs.update(tab.id, { active: true });
  await sleep(350);
  const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 60 });
  return {
    text: `Tab ${tab.id} · ${tab.title ?? ''} · ${tab.url ?? ''}`,
    isError: false,
    images: [{ data: url.slice(url.indexOf(',') + 1), mimeType: 'image/jpeg' }],
  };
}

export function bridgeDev(runs: RunManager) {
  return async (name: string, args: Record<string, unknown>): Promise<Answer> => {
    if (name === 'wren_status') return status(runs);
    if (name === 'wren_open_ui') return openUi(args);
    if (name === 'wren_ui') return driveUi(args);
    if (name === 'wren_capture') return capture(args);
    if (name === 'wren_reload') {
      // Answered first, then reloaded: the reply must leave before the worker goes.
      setTimeout(() => chrome.runtime.reload(), 300);
      return { text: 'Wren is reloading; the bridge reconnects in a few seconds.', isError: false };
    }
    if (name === 'wren_run') {
      const id = await runs.startTask(String(args.task ?? ''), {
        url: typeof args.url === 'string' ? args.url : undefined,
        active: args.background !== true,
        model:
          typeof args.model === 'string' && typeof args.providerId === 'string'
            ? { model: args.model, providerId: args.providerId }
            : undefined,
      });
      await runs.waitRun(id, seconds(args.wait_s, DEFAULT_WAIT_S) * 1000);
      return report(runs, id, false);
    }
    const id = String(args.conversation_id ?? '');
    if (name === 'wren_result') {
      await runs.waitRun(id, seconds(args.wait_s, 0) * 1000);
      return report(runs, id, args.full === true);
    }
    if (name === 'wren_stop') {
      runs.stopTask(id);
      await runs.waitRun(id, 10_000);
      return report(runs, id, false);
    }
    return { text: `${name} is not a developer tool.`, isError: true };
  };
}
