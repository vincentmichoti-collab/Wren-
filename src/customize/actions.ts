// What the Customize page does: installing and removing skills, connectors and plugins. Each function writes the store;
// the worker reads it at the start of every run.
import { deleteShortcut, listShortcuts, saveShortcut } from '@src/store/shortcuts';
import { filesFromGitHub, filesFromZip, pluginFromFiles, skillsFromFiles, connectorFromEntry } from './importers';
import type { ConnectorDraft, FileSet, McpServerEntry } from './importers';
import { label, parseGitHub, repoUrl } from './github';
import type { GitHubRef } from './github';
import { closeConnector, refreshConnector } from './mcp';
import {
  customizeStorage,
  newId,
  now,
  removeConnector,
  removeSkill,
  sameSkill,
  setSecrets,
  uniqueName,
  updateState,
  upsertConnector,
  upsertPlugin,
  upsertSkill,
} from './store';
import type { CatalogConnector } from './discover';
import { toSkillName } from './skill-md';
import type { Connector, Plugin, Skill, Source } from './types';

/**
 * Saves skills, renaming any whose name is taken by a different skill. A skill identical to one already installed, or to
 * one earlier in the same list (a plugin that ships it in several folders), is not saved again. Returns the saved skills.
 */
export async function saveSkills(skills: Skill[]): Promise<Skill[]> {
  const state = await customizeStorage.get();
  const taken = state.skills.map(s => s.name);
  const known: Skill[] = [...state.skills];
  const saved: Skill[] = [];
  for (const s of skills) {
    if (known.some(k => sameSkill(k, s))) continue;
    const name = uniqueName(s.name, taken);
    taken.push(name);
    const skill = { ...s, name };
    known.push(skill);
    saved.push(skill);
  }
  await updateState(s => ({ ...s, skills: [...s.skills, ...saved] }));
  return saved;
}

export async function createSkill(input: { name: string; description: string; body: string }): Promise<Skill> {
  const t = now();
  const [skill] = await saveSkills([
    {
      id: newId(),
      name: toSkillName(input.name),
      description: input.description.trim(),
      body: input.body.trim(),
      files: {},
      enabled: true,
      source: { kind: 'created' },
      installedAt: t,
      updatedAt: t,
    },
  ]);
  return skill;
}

export async function updateSkill(skill: Skill): Promise<void> {
  await upsertSkill({ ...skill, updatedAt: now() });
}

export async function installSkillFiles(files: FileSet, source: Source): Promise<Skill[]> {
  const skills = skillsFromFiles(files, source, now(), newId);
  if (!skills.length) throw new Error('No SKILL.md was found.');
  return saveSkills(skills);
}

/** A skill from a GitHub folder (or every skill in a repository). */
export async function installSkillFromGitHub(location: string | GitHubRef): Promise<Skill[]> {
  const r = typeof location === 'string' ? parseGitHub(location) : location;
  if (!r) throw new Error('Enter a GitHub repository or folder, such as anthropics/skills/skills/pdf.');
  return installSkillFiles(await filesFromGitHub(r), { kind: 'github', url: repoUrl(r), label: label(r) });
}

/** Skills from an uploaded file: a .zip, or a single SKILL.md. */
export async function installSkillUpload(file: File): Promise<Skill[]> {
  if (/\.(zip|skill)$/i.test(file.name)) {
    return installSkillFiles(filesFromZip(new Uint8Array(await file.arrayBuffer())), {
      kind: 'upload',
      label: file.name,
    });
  }
  const folder = toSkillName(file.name.replace(/\.md$/i, '').replace(/^skill$/i, 'skill'));
  return installSkillFiles({ [`${folder}/SKILL.md`]: await file.text() }, { kind: 'upload', label: file.name });
}

export async function setSkillEnabled(id: string, enabled: boolean): Promise<void> {
  await updateState(s => ({
    ...s,
    skills: s.skills.map(k => (k.id === id ? { ...k, enabled, updatedAt: now() } : k)),
  }));
}

export { removeSkill };

/**
 * Saves a connector draft with its secrets, then connects to list its tools. 'interactive' (from a click) opens the
 * service's sign-in window when it asks for one; 'quiet' never does. Errors are kept on the connector's status.
 */
export async function addConnector(
  draft: ConnectorDraft,
  connect: 'interactive' | 'quiet' | false = 'quiet',
): Promise<Connector> {
  const state = await customizeStorage.get();
  const t = now();
  const connector: Connector = {
    ...draft.connector,
    id: newId(),
    name: uniqueName(
      draft.connector.name,
      state.connectors.map(c => c.name),
    ),
    installedAt: t,
    updatedAt: t,
  };
  await setSecrets(connector.id, () => draft.secrets);
  await upsertConnector(connector);
  if (connect && connector.enabled) await refreshConnector(connector, connect === 'interactive').catch(() => undefined);
  return connector;
}

export function remoteDraft(input: {
  name: string;
  url: string;
  transport?: 'http' | 'sse';
  headers?: Record<string, string>;
  description?: string;
  icon?: string;
  source?: Source;
}): ConnectorDraft {
  const draft = connectorFromEntry(
    input.name.trim() || new URL(input.url).hostname,
    { type: input.transport ?? 'http', url: input.url.trim(), headers: input.headers },
    input.source ?? { kind: 'created' },
    input.description ?? '',
  );
  if (!draft || draft.connector.config.transport === 'stdio') throw new Error('Enter an https:// address.');
  draft.connector.icon = input.icon;
  draft.connector.enabled = true;
  return draft;
}

export function localDraft(input: {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  description?: string;
  source?: Source;
}): ConnectorDraft {
  const draft = connectorFromEntry(
    input.name.trim() || input.command,
    { command: input.command.trim(), args: input.args, env: input.env },
    input.source ?? { kind: 'created' },
    input.description ?? '',
  );
  if (!draft) throw new Error('Enter a command.');
  draft.connector.enabled = true;
  return draft;
}

/** A connector from the Discover catalogue: its remote endpoint when it has one, otherwise its local package. */
export function catalogDraft(entry: CatalogConnector, values: Record<string, string> = {}): ConnectorDraft {
  const source: Source = { kind: 'registry', url: entry.website, label: entry.name };
  if (entry.remote) {
    const headers = Object.fromEntries(entry.remote.headers.map(h => [h.name, values[h.name] ?? '']));
    return remoteDraft({
      name: entry.title,
      url: entry.remote.url,
      transport: entry.remote.transport,
      headers,
      description: entry.description,
      icon: entry.icon,
      source,
    });
  }
  const local = entry.local!;
  const env = Object.fromEntries(local.env.map(e => [e.name, values[e.name] ?? '']));
  return localDraft({
    name: entry.title,
    command: local.command,
    args: local.args,
    env,
    description: entry.description,
    source,
  });
}

export async function setConnectorEnabled(c: Connector, enabled: boolean): Promise<void> {
  await updateState(s => ({
    ...s,
    connectors: s.connectors.map(x => (x.id === c.id ? { ...x, enabled, updatedAt: now() } : x)),
  }));
  if (!enabled) await closeConnector(c.id);
}

export async function deleteConnector(id: string): Promise<void> {
  await closeConnector(id);
  await removeConnector(id);
}

/** Installs a plugin bundle from files: its skills, connectors and shortcuts, all tagged with the plugin's id. */
export async function installPluginFiles(files: FileSet, source: Source, fallbackName?: string): Promise<Plugin> {
  const pluginId = newId();
  const tagged: Source = { ...source, pluginId };
  const bundle = pluginFromFiles(files, tagged, now(), newId, fallbackName);
  if (!bundle) throw new Error('No plugin, skill, command or MCP server was found in these files.');
  const state = await customizeStorage.get();
  const t = now();
  const skills = await saveSkills(bundle.skills);
  const connectorIds: string[] = [];
  for (const draft of bundle.connectors) {
    // A local server runs a command on this computer: it stays off until the user has seen the command and turns it on.
    const local = draft.connector.config.transport === 'stdio';
    const connector = { ...draft.connector, source: tagged, enabled: draft.connector.enabled && !local };
    const c = await addConnector({ ...draft, connector }, 'quiet');
    connectorIds.push(c.id);
  }
  const existing = await listShortcuts();
  const shortcutIds: string[] = [];
  for (const s of bundle.shortcuts) {
    const name = uniqueName(s.name, existing.map(e => e.name).concat(['new', 'compact']));
    existing.push({ name } as never);
    shortcutIds.push(await saveShortcut({ name, description: s.description, text: s.text }));
  }
  const plugin: Plugin = {
    id: pluginId,
    name: uniqueName(
      bundle.name,
      state.plugins.map(p => p.name),
    ),
    description: bundle.description,
    version: bundle.version,
    author: bundle.author,
    enabled: true,
    source,
    skillIds: skills.map(s => s.id),
    connectorIds,
    shortcutIds,
    installedAt: t,
    updatedAt: t,
  };
  await upsertPlugin(plugin);
  return plugin;
}

export async function installPluginFromGitHub(location: string | GitHubRef, source?: Source): Promise<Plugin> {
  const r = typeof location === 'string' ? parseGitHub(location) : location;
  if (!r) throw new Error('Enter a GitHub repository or folder that holds a plugin.');
  return installPluginFiles(
    await filesFromGitHub(r),
    source ?? { kind: 'github', url: repoUrl(r), label: label(r) },
    r.path?.split('/').pop() ?? r.repo,
  );
}

export async function installPluginUpload(file: File): Promise<Plugin> {
  return installPluginFiles(
    filesFromZip(new Uint8Array(await file.arrayBuffer())),
    { kind: 'upload', label: file.name },
    file.name.replace(/\.zip$/i, ''),
  );
}

/** Switches a plugin and, through it, everything it installed. */
export async function setPluginEnabled(id: string, enabled: boolean): Promise<void> {
  await updateState(s => ({
    ...s,
    plugins: s.plugins.map(p => (p.id === id ? { ...p, enabled, updatedAt: now() } : p)),
  }));
  if (!enabled) {
    const plugin = (await customizeStorage.get()).plugins.find(p => p.id === id);
    for (const c of plugin?.connectorIds ?? []) await closeConnector(c);
  }
}

/** Removes a plugin and everything it installed. */
export async function uninstallPlugin(id: string): Promise<void> {
  const plugin = (await customizeStorage.get()).plugins.find(p => p.id === id);
  if (!plugin) return;
  for (const s of plugin.skillIds) await removeSkill(s);
  for (const c of plugin.connectorIds) await deleteConnector(c);
  for (const sc of plugin.shortcutIds) await deleteShortcut(sc).catch(() => undefined);
  await updateState(s => ({ ...s, plugins: s.plugins.filter(p => p.id !== id) }));
}

/** Connectors from pasted JSON: `.mcp.json`, Claude Desktop's config, or a single server entry. */
export async function importConnectorsJson(text: string): Promise<Connector[]> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('That is not valid JSON.');
  }
  const root = json as Record<string, unknown>;
  const servers = (root.mcpServers ?? ('url' in root || 'command' in root ? { server: root } : root)) as Record<
    string,
    McpServerEntry
  >;
  const out: Connector[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    const draft = connectorFromEntry(name, entry, { kind: 'created' });
    if (draft) out.push(await addConnector(draft));
  }
  if (!out.length) throw new Error('No MCP server was found in that JSON.');
  return out;
}

export async function addMarketplace(location: string): Promise<void> {
  const text = location.trim();
  if (!parseGitHub(text) && !/^https:\/\/.+\.json/i.test(text)) {
    throw new Error('Enter a GitHub repository (owner/repo) or an https link to a marketplace.json.');
  }
  await updateState(s =>
    s.marketplaces.some(m => m.location === text)
      ? s
      : { ...s, marketplaces: [...s.marketplaces, { id: newId(), location: text }] },
  );
}

export async function removeMarketplace(id: string): Promise<void> {
  await updateState(s => ({ ...s, marketplaces: s.marketplaces.filter(m => m.id !== id) }));
}

export async function addSkillRepo(location: string): Promise<void> {
  const text = location.trim();
  if (!parseGitHub(text)) throw new Error('Enter a GitHub repository, such as anthropics/skills.');
  await updateState(s => (s.skillRepos.includes(text) ? s : { ...s, skillRepos: [...s.skillRepos, text] }));
}

export async function removeSkillRepo(location: string): Promise<void> {
  await updateState(s => ({ ...s, skillRepos: s.skillRepos.filter(r => r !== location) }));
}
