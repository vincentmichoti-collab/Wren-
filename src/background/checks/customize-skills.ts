// Skills and plugins, end to end with the scripted fake model: a skill folder and a plugin (fixtures/pages/customize/) are
// zipped and installed through the same upload path as Settings → Customize, then a run in the panel shows what the
// agent gets.
//
// customize-skill: the skill's description is in the system prompt, skill_view loads its body and lists its files, and
// read_skill_file reads a bundled file.
// customize-plugin: the plugin's skill, its command as a `/` shortcut that sends the command's text, and its connector
// (a local server) added switched off, so the run does not offer its tools.
import { zipSync, strToU8 } from 'fflate';
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { installPluginUpload, installSkillUpload, removeSkill, uninstallPlugin } from '@src/customize/actions';
import { customizeStorage } from '@src/customize/store';
import { listShortcuts } from '@src/store/shortcuts';

const SKILL_FILES = ['fixture-skill/SKILL.md', 'fixture-skill/reference.md'];
const PLUGIN_FILES = [
  '.claude-plugin/plugin.json',
  '.mcp.json',
  'commands/fixture-cmd.md',
  'skills/plugin-skill/SKILL.md',
];

/** The fixture files under `folder`, zipped inside one top-level folder, as a download from GitHub is. */
async function zipOf(folder: string, paths: string[], name: string): Promise<File> {
  const entries: Record<string, Uint8Array> = {};
  for (const path of paths) {
    const response = await fetch(`${FIXTURE_ORIGIN}/customize/${folder}/${path}`);
    if (!response.ok) throw new Error(`fixture file ${folder}/${path}: ${response.status}`);
    entries[`${name}-main/${path}`] = strToU8(await response.text());
  }
  return new File([zipSync(entries)], `${name}.zip`, { type: 'application/zip' });
}

interface LlmRequest {
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ function?: { name?: string } }>;
}

async function llmRequests(): Promise<LlmRequest[]> {
  return (await fetch(`${FIXTURE_ORIGIN}/__llm/requests`)).json();
}

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map(p => (p as { text?: string }).text ?? '').join('\n')
      : JSON.stringify(content ?? '');
const system = (r?: LlmRequest) =>
  (r?.messages ?? [])
    .filter(m => m.role === 'system')
    .map(m => textOf(m.content))
    .join('\n');
const toolResults = (r?: LlmRequest) =>
  (r?.messages ?? [])
    .filter(m => m.role === 'tool')
    .map(m => textOf(m.content))
    .join('\n');
const toolNames = (r?: LlmRequest) => (r?.tools ?? []).map(t => t.function?.name ?? '');

/** A page tab with the panel opened for it in a tab of its own, as the panel checks do. */
async function openPanelFor(): Promise<{ page: chrome.tabs.Tab; view: chrome.tabs.Tab }> {
  const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/c-text.html`, active: false });
  await waitForLoad(page.id!);
  const view = await chrome.tabs.create({ url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`), active: true });
  await waitForLoad(view.id!);
  await sleep(800);
  return { page, view };
}

function failIf(report: Record<string, unknown>, extra: Record<string, unknown> = {}): void {
  const failed = Object.entries(report).filter(([, v]) => v === false);
  if (failed.length) throw new Error(JSON.stringify({ failed: failed.map(([k]) => k), ...report, ...extra }, null, 1));
}

defineCheck({
  name: 'customize-skill',
  title: 'Skills: installed from a zip, seen, loaded and read by the agent',
  description: "The skill's description is in the prompt; skill_view loads it; read_skill_file reads its bundled file.",
  async run() {
    await seedFixtureModel();
    const [skill] = await installSkillUpload(await zipOf('skill', SKILL_FILES, 'fixture-skill'));
    const { page, view } = await openPanelFor();
    try {
      await scriptReplies([
        { toolCalls: [{ name: 'skill_view', input: { name: skill.name } }] },
        { toolCalls: [{ name: 'read_skill_file', input: { name: skill.name, path: 'reference.md' } }] },
        { text: 'The greeting is Kq7Done.' },
      ]);
      await panel(page.id!, 'type-send', { text: 'Give me the fixture greeting.' });
      await waitForText(page.id!, 'Kq7Done', 30_000);
      const requests = await llmRequests();
      const report = {
        installed: skill.name === 'fixture-skill' && skill.files['reference.md']?.includes('Kq7SkillFile') === true,
        descriptionInPrompt: system(requests[0]).includes('Kq7SkillDesc'),
        bodyNotInPrompt: !system(requests[0]).includes('Kq7SkillBody'),
        toolsOffered: ['skill_view', 'read_skill_file'].every(n => toolNames(requests[0]).includes(n)),
        useSkillLoaded:
          toolResults(requests[1]).includes('Kq7SkillBody') && toolResults(requests[1]).includes('reference.md'),
        fileRead: toolResults(requests[2]).includes('Kq7SkillFile'),
        requests: requests.length,
      };
      failIf(report, { system: system(requests[0]).slice(-1500), results: toolResults(requests[2]).slice(-1500) });
      return report;
    } finally {
      await removeSkill(skill.id);
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
  },
});

defineCheck({
  name: 'customize-plugin',
  title: 'Plugins: a skill, a command shortcut and a connector added switched off',
  description:
    'A plugin zip installs its skill (seen by the agent), its command as a / shortcut, and its local connector switched off.',
  async run() {
    await seedFixtureModel();
    const plugin = await installPluginUpload(await zipOf('plugin', PLUGIN_FILES, 'fixture-plugin'));
    const { page, view } = await openPanelFor();
    try {
      const state = await customizeStorage.get();
      const connector = state.connectors.find(c => plugin.connectorIds.includes(c.id));
      const shortcuts = (await listShortcuts()).filter(s => plugin.shortcutIds.includes(s.id));
      const pluginSkill = state.skills.find(s => plugin.skillIds.includes(s.id));

      // The launcher lists the command when the user types `/`.
      const typed = await panel(page.id!, 'fill', { label: 'Ask anything…', text: '/fixture' });
      await sleep(400);
      const launcher = (await panel(page.id!, 'read')).body;
      await panel(page.id!, 'fill', { label: 'Ask anything…', text: '' });

      // Picking it sends the command's text as the user's message.
      await scriptReplies([{ text: 'Kq7CommandRan.' }]);
      await panel(page.id!, 'type-send', { text: '/fixture-cmd' });
      await waitForText(page.id!, 'Kq7CommandRan', 30_000);
      const requests = await llmRequests();
      const last = requests.at(-1);
      const userText = (last?.messages ?? [])
        .filter(m => m.role === 'user')
        .map(m => textOf(m.content))
        .join('\n');

      const report = {
        name: plugin.name === 'fixture-plugin',
        skillInstalled: pluginSkill?.name === 'plugin-skill',
        shortcut: shortcuts.length === 1 && shortcuts[0].name === 'fixture-cmd',
        shortcutDescription: shortcuts[0]?.description.includes('Kq7CommandDesc') === true,
        launcherShows: typed.ok && launcher.includes('fixture-cmd') && launcher.includes('Kq7CommandDesc'),
        commandSent: userText.includes('Kq7CommandText'),
        argumentsPlaceholderGone: !userText.includes('$ARGUMENTS'),
        connectorAdded: !!connector && connector.config.transport === 'stdio',
        connectorOff: connector?.enabled === false,
        skillInPrompt: system(last).includes('Kq7PluginSkillDesc'),
        connectorNotOffered: !toolNames(last).some(n => n.startsWith('fixture-local__')),
      };
      failIf(report, { userText: userText.slice(0, 600), launcher: launcher.slice(0, 800) });
      return report;
    } finally {
      await uninstallPlugin(plugin.id);
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
  },
});
