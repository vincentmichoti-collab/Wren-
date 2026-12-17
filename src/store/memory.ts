// Memory that lasts across conversations, in three stores kept in chrome.storage.local:
// - the profile: short facts about the user, each saved only after the user confirmed it on a card (or typed it in
//   Settings), with where it came from: the user's own words, or a page;
// - site notes: what the agent learned about working on a site, written only for the site of the tab it works in;
// - procedures: the steps of a task that finished with outcome success on a site, as role, name and ancestry
//   locators, offered as a hint when a similar task starts there. A procedure that fails is demoted, and dropped when it
//   fails again.
// Notes and procedures expire. Every function here is pure; the storages hold the values.
import { createStorage } from './storage';
import { similarity, terms } from './memory-search';

export type MemorySource = 'user' | 'page';

export interface ProfileItem {
  id: string;
  text: string;
  /** Whether the fact was in the user's own messages, or came from what the agent read on pages. */
  source: MemorySource;
  /** Set when the user typed or edited it in Settings. */
  edited?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SiteNote {
  id: string;
  text: string;
  /** 'agent': written by the agent from what it saw on the site; 'user': typed in Settings. */
  source: 'agent' | 'user';
  at: number;
}

export type StepAction = 'navigate' | 'click' | 'set' | 'type' | 'press' | 'fill_form' | 'select' | 'upload';

export interface ProcedureStep {
  action: StepAction;
  /** The element as the page named it: role, name and ancestry, for example 'button "Add" in row "Blue mug"'. */
  target?: string;
  /** A value to enter: literal, or a parameter such as "{search}" filled from the new task. */
  value?: string;
  /** For navigate: the address, with parameters in place of the task's words. */
  url?: string;
  /** For press: the keys. */
  keys?: string;
}

export interface Procedure {
  id: string;
  /** The user's request that the procedure carried out, cut to one line. */
  task: string;
  steps: ProcedureStep[];
  /** Parameter names used in the steps, with the value they had in the recorded run. */
  params: Record<string, string>;
  successes: number;
  /** Failures since the last success. One demotes the procedure; MAX_FAILURES drops it. */
  failures: number;
  createdAt: number;
  lastUsedAt: number;
}

export interface SiteMemory {
  notes: SiteNote[];
  procedures: Procedure[];
}

export type SiteMemories = Record<string, SiteMemory>;

export interface MemorySwitches {
  profile: boolean;
  recall: boolean;
  sites: boolean;
}

export const DEFAULT_SWITCHES: MemorySwitches = { profile: true, recall: true, sites: true };

export const PROFILE_MAX_ITEMS = 50;
export const PROFILE_TEXT_MAX = 300;
export const NOTE_TEXT_MAX = 300;
export const NOTES_PER_SITE = 12;
export const PROCEDURES_PER_SITE = 10;
export const MAX_STEPS = 25;
export const MAX_MEMORY_SITES = 200;
/** A site note is kept this long after it was written. */
export const NOTE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** A procedure is kept this long after it was last recorded or used. */
export const PROCEDURE_TTL_MS = 60 * 24 * 60 * 60 * 1000;
export const MAX_FAILURES = 2;
/** How close a new task must be to a procedure's task (0 to 1) for the procedure to be offered. */
export const PROCEDURE_MATCH = 0.34;

export const profileStorage = createStorage<ProfileItem[]>('nb.memory.profile', [], { liveUpdate: true });
export const siteMemoryStorage = createStorage<SiteMemories>('nb.memory.sites', {}, { liveUpdate: true });
export const memorySwitchesStorage = createStorage<MemorySwitches>('nb.memory.switches', DEFAULT_SWITCHES, {
  liveUpdate: true,
  merge: stored => ({ ...DEFAULT_SWITCHES, ...(stored && typeof stored === 'object' ? stored : {}) }),
});

function newId(): string {
  return crypto.randomUUID();
}

/** One line, without control or invisible characters, cut to `max`. */
export function cleanText(text: unknown, max: number): string {
  return (
    String(text ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
      .trim()
  );
}

// The profile.

/** Adds a fact. The same fact again only refreshes it; the oldest go first beyond PROFILE_MAX_ITEMS. */
export function addProfileItem(
  items: ProfileItem[],
  fact: { text: string; source: MemorySource; edited?: boolean },
  now: number,
): ProfileItem[] {
  const text = cleanText(fact.text, PROFILE_TEXT_MAX);
  if (!text) return items;
  const same = items.find(i => i.text.toLowerCase() === text.toLowerCase());
  if (same) return items.map(i => (i === same ? { ...i, updatedAt: now } : i));
  const item: ProfileItem = {
    id: newId(),
    text,
    source: fact.source,
    ...(fact.edited ? { edited: true } : {}),
    createdAt: now,
    updatedAt: now,
  };
  const next = [...items, item];
  return next.length > PROFILE_MAX_ITEMS ? next.slice(next.length - PROFILE_MAX_ITEMS) : next;
}

/** The user's edit in Settings. An empty text removes the item. */
export function editProfileItem(items: ProfileItem[], id: string, text: string, now: number): ProfileItem[] {
  const clean = cleanText(text, PROFILE_TEXT_MAX);
  if (!clean) return removeProfileItem(items, id);
  return items.map(i => (i.id === id ? { ...i, text: clean, edited: true, updatedAt: now } : i));
}

export function removeProfileItem(items: ProfileItem[], id: string): ProfileItem[] {
  return items.filter(i => i.id !== id);
}

/**
 * Where a proposed fact came from: the user's own words when most of its words are in the user's messages of the
 * conversation, otherwise a page. Decided by the extension from the stored messages, never by the model.
 */
export function sourceOf(fact: string, userWords: string): MemorySource {
  const wanted = terms(fact);
  if (!wanted.length) return 'page';
  const said = new Set(terms(userWords));
  const found = wanted.filter(w => said.has(w)).length;
  return found / wanted.length >= 0.6 ? 'user' : 'page';
}

// Site notes and procedures.

const empty = (): SiteMemory => ({ notes: [], procedures: [] });

/** Drops expired notes and procedures, and sites left with nothing. */
export function pruneSites(sites: SiteMemories, now: number): SiteMemories {
  const next: SiteMemories = {};
  for (const [site, memory] of Object.entries(sites)) {
    const notes = memory.notes.filter(n => n.source === 'user' || now - n.at <= NOTE_TTL_MS);
    const procedures = memory.procedures.filter(p => now - p.lastUsedAt <= PROCEDURE_TTL_MS);
    if (notes.length || procedures.length) next[site] = { notes, procedures };
  }
  return next;
}

function lastTouched(memory: SiteMemory): number {
  return Math.max(0, ...memory.notes.map(n => n.at), ...memory.procedures.map(p => p.lastUsedAt));
}

/** Keeps at most MAX_MEMORY_SITES sites, dropping the ones least recently touched. */
function capSites(sites: SiteMemories): SiteMemories {
  const names = Object.keys(sites);
  if (names.length <= MAX_MEMORY_SITES) return sites;
  const next = { ...sites };
  names
    .sort((a, b) => lastTouched(sites[a]) - lastTouched(sites[b]))
    .slice(0, names.length - MAX_MEMORY_SITES)
    .forEach(s => delete next[s]);
  return next;
}

/** Adds a note for one site. A note with the same text only refreshes; the oldest go first beyond NOTES_PER_SITE. */
export function addSiteNote(
  sites: SiteMemories,
  site: string,
  text: string,
  source: SiteNote['source'],
  now: number,
): SiteMemories {
  const clean = cleanText(text, NOTE_TEXT_MAX);
  if (!site || !clean) return sites;
  const memory = sites[site] ?? empty();
  const same = memory.notes.find(n => n.text.toLowerCase() === clean.toLowerCase());
  const notes = same
    ? memory.notes.map(n => (n === same ? { ...n, at: now } : n))
    : [...memory.notes, { id: newId(), text: clean, source, at: now }].slice(-NOTES_PER_SITE);
  return capSites({ ...sites, [site]: { ...memory, notes } });
}

export function editSiteNote(sites: SiteMemories, site: string, id: string, text: string, now: number): SiteMemories {
  const memory = sites[site];
  if (!memory) return sites;
  const clean = cleanText(text, NOTE_TEXT_MAX);
  if (!clean) return removeSiteNote(sites, site, id);
  return {
    ...sites,
    [site]: {
      ...memory,
      notes: memory.notes.map(n => (n.id === id ? { ...n, text: clean, source: 'user', at: now } : n)),
    },
  };
}

export function removeSiteNote(sites: SiteMemories, site: string, id: string): SiteMemories {
  const memory = sites[site];
  if (!memory) return sites;
  return pruneEmpty({ ...sites, [site]: { ...memory, notes: memory.notes.filter(n => n.id !== id) } }, site);
}

export function removeProcedure(sites: SiteMemories, site: string, id: string): SiteMemories {
  const memory = sites[site];
  if (!memory) return sites;
  return pruneEmpty({ ...sites, [site]: { ...memory, procedures: memory.procedures.filter(p => p.id !== id) } }, site);
}

export function forgetSite(sites: SiteMemories, site: string): SiteMemories {
  const next = { ...sites };
  delete next[site];
  return next;
}

function pruneEmpty(sites: SiteMemories, site: string): SiteMemories {
  const memory = sites[site];
  if (memory && !memory.notes.length && !memory.procedures.length) return forgetSite(sites, site);
  return sites;
}

/** What the steps do, without values: two procedures with the same shape are the same procedure. */
export function shapeOf(steps: ProcedureStep[]): string {
  return steps.map(s => `${s.action}:${s.target ?? s.keys ?? ''}`).join('|');
}

/**
 * Records a procedure after a task finished with outcome success. A procedure for a similar task with the same steps
 * is refreshed (its count goes up and its failures reset); otherwise the new one is added.
 */
export function recordProcedure(
  sites: SiteMemories,
  site: string,
  found: { task: string; steps: ProcedureStep[]; params: Record<string, string> },
  now: number,
): SiteMemories {
  const steps = found.steps.slice(0, MAX_STEPS);
  const task = cleanText(found.task, 200);
  if (!site || !task || !steps.length) return sites;
  const memory = sites[site] ?? empty();
  const shape = shapeOf(steps);
  const same = memory.procedures.find(p => shapeOf(p.steps) === shape && similarity(p.task, task) >= PROCEDURE_MATCH);
  const procedures = same
    ? memory.procedures.map(p =>
        p === same
          ? { ...p, task, steps, params: found.params, successes: p.successes + 1, failures: 0, lastUsedAt: now }
          : p,
      )
    : [
        ...memory.procedures,
        { id: newId(), task, steps, params: found.params, successes: 1, failures: 0, createdAt: now, lastUsedAt: now },
      ]
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
        .slice(-PROCEDURES_PER_SITE);
  return capSites({ ...sites, [site]: { ...memory, procedures } });
}

/** A run that was offered a procedure did not succeed: the procedure is demoted, and dropped at MAX_FAILURES. */
export function procedureFailed(sites: SiteMemories, site: string, id: string, now: number): SiteMemories {
  const memory = sites[site];
  if (!memory) return sites;
  const procedures = memory.procedures
    .map(p => (p.id === id ? { ...p, failures: p.failures + 1, lastUsedAt: now } : p))
    .filter(p => p.failures < MAX_FAILURES);
  return pruneEmpty({ ...sites, [site]: { ...memory, procedures } }, site);
}

/** The procedures of a site that fit a task, best first: fresh, close enough, and not dropped. */
export function matchProcedures(
  sites: SiteMemories,
  site: string,
  task: string,
  now: number,
  limit = 2,
): Array<{ procedure: Procedure; score: number }> {
  const memory = sites[site];
  if (!memory) return [];
  return memory.procedures
    .filter(p => now - p.lastUsedAt <= PROCEDURE_TTL_MS && p.failures < MAX_FAILURES)
    .map(procedure => ({ procedure, score: similarity(procedure.task, task) - procedure.failures * 0.1 }))
    .filter(m => m.score >= PROCEDURE_MATCH)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** The fresh notes of a site, newest first. */
export function notesFor(sites: SiteMemories, site: string, now: number): SiteNote[] {
  return (sites[site]?.notes ?? [])
    .filter(n => n.source === 'user' || now - n.at <= NOTE_TTL_MS)
    .sort((a, b) => b.at - a.at);
}
