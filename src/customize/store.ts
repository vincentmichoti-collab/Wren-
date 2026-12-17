// The Customize state and secrets in chrome.storage.local, live across the worker and the pages.
import { createStorage } from '@src/store/storage';
import { newId } from '@src/store/conversations';
import { EMPTY_STATE } from './types';
import type { Connector, ConnectorSecrets, ConnectorStatus, CustomizeState, Plugin, Skill } from './types';

function merge(stored: unknown): CustomizeState {
  const s = (stored ?? {}) as Partial<CustomizeState>;
  return {
    version: 1,
    skills: Array.isArray(s.skills) ? s.skills : [],
    connectors: Array.isArray(s.connectors) ? s.connectors : [],
    plugins: Array.isArray(s.plugins) ? s.plugins : [],
    marketplaces: Array.isArray(s.marketplaces) ? s.marketplaces : EMPTY_STATE.marketplaces,
    skillRepos: Array.isArray(s.skillRepos) ? s.skillRepos : EMPTY_STATE.skillRepos,
  };
}

export const customizeStorage = createStorage<CustomizeState>('nb.customize', EMPTY_STATE, {
  liveUpdate: true,
  merge,
});

/** Connector secrets by connector id. Never exported, never shown back in full. */
export const secretsStorage = createStorage<Record<string, ConnectorSecrets>>(
  'nb.customize.secrets',
  {},
  { liveUpdate: true, merge: stored => (stored && typeof stored === 'object' ? (stored as never) : {}) },
);

/** The last known state of each connector, for the settings page; the worker and the page both write it. */
export const statusStorage = createStorage<Record<string, ConnectorStatus>>(
  'nb.customize.status',
  {},
  { liveUpdate: true, merge: stored => (stored && typeof stored === 'object' ? (stored as never) : {}) },
);

export const now = () => new Date().toISOString();
export { newId };

export async function updateState(change: (s: CustomizeState) => CustomizeState): Promise<void> {
  await customizeStorage.set(s => change(s));
}

/** Records a connector's state, keeping what is known about its transport and tool list unless `status` says it. */
export async function setStatus(id: string, status: Omit<ConnectorStatus, 'checkedAt'>): Promise<void> {
  await statusStorage.set(s => {
    const { via, listedAt, ttlMs } = s[id] ?? {};
    return { ...s, [id]: { via, listedAt, ttlMs, ...status, checkedAt: now() } };
  });
}

export async function getSecrets(id: string): Promise<ConnectorSecrets> {
  return (await secretsStorage.get())[id] ?? {};
}

export async function setSecrets(id: string, change: (s: ConnectorSecrets) => ConnectorSecrets): Promise<void> {
  await secretsStorage.set(all => ({ ...all, [id]: change(all[id] ?? {}) }));
}

export async function deleteSecrets(id: string): Promise<void> {
  await secretsStorage.set(all => {
    const next = { ...all };
    delete next[id];
    return next;
  });
}

/** A skill's name without the -2, -3… that uniqueName added. */
export function baseSkillName(name: string): string {
  return name.replace(/-\d+$/, '');
}

/** Whether two skills are the same skill: the same name (before any -2), description and instructions. */
export function sameSkill(
  a: Pick<Skill, 'name' | 'description' | 'body'>,
  b: Pick<Skill, 'name' | 'description' | 'body'>,
) {
  return baseSkillName(a.name) === baseSkillName(b.name) && a.description === b.description && a.body === b.body;
}

/**
 * Removes copies of a skill: the same skill installed again under -2, -3… (older installs did that for every repeat
 * and for plugins that ship a skill in several folders). The earliest copy is kept; plugins drop the ids removed.
 */
export function withoutDuplicateSkills(state: CustomizeState): CustomizeState {
  const kept: Skill[] = [];
  const removed = new Set<string>();
  const ordered = [...state.skills].sort((a, b) => a.installedAt.localeCompare(b.installedAt));
  for (const skill of ordered) {
    if (kept.some(k => sameSkill(k, skill))) removed.add(skill.id);
    else kept.push(skill);
  }
  if (!removed.size) return state;
  return {
    ...state,
    skills: state.skills.filter(s => !removed.has(s.id)),
    plugins: state.plugins.map(p => ({ ...p, skillIds: p.skillIds.filter(id => !removed.has(id)) })),
  };
}

/** A name not yet taken among `taken`, by adding -2, -3… */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  if (!set.has(name)) return name;
  for (let i = 2; ; i++) if (!set.has(`${name}-${i}`)) return `${name}-${i}`;
}

export async function upsertSkill(skill: Skill): Promise<void> {
  await updateState(s => {
    const i = s.skills.findIndex(k => k.id === skill.id);
    const skills = [...s.skills];
    if (i >= 0) skills[i] = skill;
    else skills.push(skill);
    return { ...s, skills };
  });
}

export async function upsertConnector(connector: Connector): Promise<void> {
  await updateState(s => {
    const i = s.connectors.findIndex(c => c.id === connector.id);
    const connectors = [...s.connectors];
    if (i >= 0) connectors[i] = connector;
    else connectors.push(connector);
    return { ...s, connectors };
  });
}

export async function patchConnector(id: string, patch: Partial<Connector>): Promise<void> {
  await updateState(s => ({
    ...s,
    connectors: s.connectors.map(c => (c.id === id ? { ...c, ...patch, updatedAt: now() } : c)),
  }));
}

/** Stores a connector's tool list without marking it edited, so its open connection is kept. */
export async function saveTools(id: string, tools: Connector['tools']): Promise<void> {
  await updateState(s => ({ ...s, connectors: s.connectors.map(c => (c.id === id ? { ...c, tools } : c)) }));
}

export async function patchSkill(id: string, patch: Partial<Skill>): Promise<void> {
  await updateState(s => ({
    ...s,
    skills: s.skills.map(k => (k.id === id ? { ...k, ...patch, updatedAt: now() } : k)),
  }));
}

export async function removeSkill(id: string): Promise<void> {
  await updateState(s => ({
    ...s,
    skills: s.skills.filter(k => k.id !== id),
    plugins: s.plugins.map(p => ({ ...p, skillIds: p.skillIds.filter(k => k !== id) })),
  }));
}

export async function removeConnector(id: string): Promise<void> {
  await updateState(s => ({
    ...s,
    connectors: s.connectors.filter(c => c.id !== id),
    plugins: s.plugins.map(p => ({ ...p, connectorIds: p.connectorIds.filter(c => c !== id) })),
  }));
  await deleteSecrets(id);
  await statusStorage.set(all => {
    const next = { ...all };
    delete next[id];
    return next;
  });
}

export async function upsertPlugin(plugin: Plugin): Promise<void> {
  await updateState(s => {
    const i = s.plugins.findIndex(p => p.id === plugin.id);
    const plugins = [...s.plugins];
    if (i >= 0) plugins[i] = plugin;
    else plugins.push(plugin);
    return { ...s, plugins };
  });
}
