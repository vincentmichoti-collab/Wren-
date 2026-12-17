// Real sites, driven through the layer the way the product's agent drives it (an agent session in Auto mode, no
// model): navigate, observe, find, type, click. Each step reports its time and outcome, so failures on real pages can be
// told apart from model mistakes. Arguments: {"only": ["wikipedia", ...]} to run some of the tasks.
import { controllerReady } from '@src/extension/layer';
import { createAgentSession } from '@src/extension/agent-session';
import type { Result, Session, SnapshotData } from '@src/browser-control';
import { defineCheck } from './registry';
import { sleep } from './helpers';

interface Step {
  step: string;
  ms: number;
  ok: boolean;
  code?: string;
  text: string;
}

async function run(
  session: Session,
  steps: Step[],
  step: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<Result> {
  const start = performance.now();
  console.info(`[real-tasks] start ${step}`);
  let result: Result;
  try {
    result = await session.call(tool, args);
  } catch (error) {
    result = { ok: false, text: String((error as Error)?.message ?? error) } as Result;
  }
  console.info(`[real-tasks] end ${step} ok=${result.ok} ${Math.round(performance.now() - start)}ms`);
  steps.push({
    step,
    ms: Math.round(performance.now() - start),
    ok: result.ok,
    code: result.error?.code,
    text: (result.text ?? '').slice(0, step.startsWith('snapshot') ? 6000 : 400),
  });
  return result;
}

/** The first ref in a find result's text, like "[a12]". */
function firstRef(result: Result): string | null {
  return /\[([a-z]+\d+)\]/.exec(result.text ?? '')?.[1] ?? null;
}

type Task = (session: Session, tabId: number, steps: Step[]) => Promise<void>;

const TASKS: Record<string, Task> = {
  async wikipedia(session, tabId, steps) {
    await run(session, steps, 'navigate', 'navigate', { tabId, url: 'https://en.wikipedia.org/wiki/Main_Page' });
    const snap = await run(session, steps, 'snapshot', 'snapshot', { tabId });
    steps.push({ step: 'snapshot refs', ms: 0, ok: true, text: String((snap.data as SnapshotData | undefined)?.refs) });
    const box = await run(session, steps, 'find search box', 'find', { tabId, role: 'searchbox' });
    const ref = firstRef(box);
    if (!ref) return;
    await run(session, steps, 'type + submit', 'type', { target: { ref }, text: 'Nairobi', submit: true });
    const after = await run(session, steps, 'read url', 'tabs', { action: 'list' });
    steps.push({ step: 'landed', ms: 0, ok: /Nairobi/i.test(after.text), text: after.text.slice(0, 300) });
  },
  async hackernews(session, tabId, steps) {
    await run(session, steps, 'navigate', 'navigate', { tabId, url: 'https://news.ycombinator.com/' });
    await run(session, steps, 'snapshot', 'snapshot', { tabId });
    const shot = await chrome.tabs.captureVisibleTab({ format: 'png' }).catch(() => '');
    steps.push({ step: 'screenshot', ms: 0, ok: !!shot, text: shot.slice(0, 40) });
    (globalThis as { __hnShot?: string }).__hnShot = shot;
    const more = await run(session, steps, 'find More', 'find', { tabId, role: 'link', name: 'More' });
    const ref = firstRef(more);
    if (!ref) return;
    await run(session, steps, 'click More', 'click', { target: { ref } });
    const after = await run(session, steps, 'read url', 'tabs', { action: 'list' });
    steps.push({ step: 'landed', ms: 0, ok: /\?p=2/.test(after.text), text: after.text.slice(0, 300) });
  },
  async duckduckgo(session, tabId, steps) {
    await run(session, steps, 'navigate', 'navigate', { tabId, url: 'https://duckduckgo.com/' });
    await run(session, steps, 'snapshot', 'snapshot', { tabId });
    const box = await run(session, steps, 'find search', 'find', { tabId, role: 'combobox' });
    const ref =
      firstRef(box) ?? firstRef(await run(session, steps, 'find textbox', 'find', { tabId, role: 'textbox' }));
    if (!ref) return;
    await run(session, steps, 'type + submit', 'type', { target: { ref }, text: 'weather Nairobi', submit: true });
    const after = await run(session, steps, 'read url', 'tabs', { action: 'list' });
    steps.push({ step: 'landed', ms: 0, ok: /q=weather/.test(after.text), text: after.text.slice(0, 300) });
  },
  async sheets(session, tabId, steps) {
    await run(session, steps, 'navigate', 'navigate', { tabId, url: 'https://docs.google.com/spreadsheets/create' });
    await run(session, steps, 'snapshot', 'snapshot', { tabId });
  },
};

defineCheck({
  name: 'real-tasks',
  title: 'Real sites through the layer, as the agent drives them',
  description: 'Navigate, observe, find, type and click on real sites with an agent session in Auto mode.',
  async run(args) {
    const controller = await controllerReady;
    const session = createAgentSession(controller, {
      decideWrite: () => ({ decision: 'run', by: 'auto', canRemember: false }),
    });
    const only = (args.only as string[] | undefined) ?? Object.keys(TASKS);
    const report: Record<string, Step[]> = {};
    for (const name of only) {
      const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
      const steps: Step[] = [];
      try {
        console.info(`[real-tasks] share ${name}`);
        await session.share(tab.id!);
        console.info(`[real-tasks] shared ${name}`);
        await TASKS[name](session, tab.id!, steps);
      } catch (error) {
        steps.push({ step: 'task error', ms: 0, ok: false, text: String((error as Error)?.message ?? error) });
      } finally {
        await session.unshareTab(tab.id!).catch(() => undefined);
        await chrome.tabs.remove(tab.id!).catch(() => undefined);
        await sleep(300);
      }
      report[name] = steps;
    }
    await controller.closeSession(session);
    const image = (globalThis as { __hnShot?: string }).__hnShot;
    return image ? { ...report, image } : report;
  },
});
