// The bridge's developer tools in the real worker: wren_run starts a scripted task in a new tab and returns its trace
// (the call, its result and the answer), and wren_logs returns what the worker logged.
import { defineCheck } from './registry';
import { scriptReplies, seedFixtureModel } from './panel-chat';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { runManager } from '@src/extension/index';
import { bridgeDev } from '@src/extension/bridge-dev';
import { readLogs } from '@src/bridge/dev';

defineCheck({
  name: 'bridge-dev',
  title: 'Claude Code can run a task and read its trace',
  description: 'wren_run runs a scripted task in a new tab and returns each call, its result and the answer.',
  async run() {
    await seedFixtureModel();
    await scriptReplies([{ toolCalls: [{ name: 'snapshot', input: {} }] }, { text: 'Traced.' }]);
    const dev = bridgeDev(runManager);
    const ran = await dev('wren_run', { task: 'Take a snapshot', url: `${FIXTURE_ORIGIN}/g-writes.html`, wait_s: 60 });
    const id = /conversation_id: (\S+)/.exec(ran.text)?.[1];
    try {
      if (ran.isError) throw new Error(ran.text);
      for (const want of ['USER: Take a snapshot', '→ snapshot', '← snapshot:', 'WREN: Traced.', 'status: done']) {
        if (!ran.text.includes(want)) throw new Error(`the trace lacks "${want}":\n${ran.text}`);
      }
      console.warn('[bridge-dev] a warning for wren_logs');
      if (!readLogs().includes('a warning for wren_logs')) throw new Error('wren_logs did not keep the warning');
      const status = await dev('wren_status', {});
      if (!/providers: .+/.test(status.text)) throw new Error(`status lacks providers:\n${status.text}`);
      // The screen tools: the side panel for the run's page tab, read through its hook, and a picture of the tab.
      const pageTab = Number(/tabs: (\d+)/.exec(ran.text)?.[1]);
      const opened = await dev('wren_open_ui', { page: 'panel', tab_id: pageTab });
      const panelTab = Number(/opened in tab (\d+)/.exec(opened.text)?.[1]);
      const read = await dev('wren_ui', { page: 'panel', tab_id: pageTab, op: 'read' });
      if (read.isError || !read.text.includes('Traced.'))
        throw new Error(`the panel did not show the run:
${read.text}`);
      const shot = await dev('wren_capture', { tab_id: panelTab });
      if (!shot.images?.[0]?.data) throw new Error('wren_capture returned no picture');
      await chrome.tabs.remove(panelTab).catch(() => undefined);
      return { trace: ran.text.slice(0, 1500), status: status.text, panel: read.text.slice(0, 500) };
    } finally {
      const conversation = id ? (await import('@src/store/conversations')).getConversation(id) : undefined;
      for (const tab of (await conversation)?.tabs ?? []) await chrome.tabs.remove(tab).catch(() => undefined);
    }
  },
});
