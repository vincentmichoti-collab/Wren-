// Learned skills: what the agent worked out once and can reuse, such as the fastest way to get a kind of data from a
// site, often as a run_code program. Written by the agent (skill_manage) and by the review after a run; kept in
// IndexedDB with their health: a skill that fails twice in a row is archived, so a broken one stops being offered.
// The design follows Hermes Agent's skills, curator and background review (MIT, NousResearch/hermes-agent; see NOTICE).
import { db } from './db';
import { terms } from './memory-search';

export type SkillStatus = 'draft' | 'verified' | 'archived';

export interface Skill {
  /** Lowercase words joined by hyphens, such as `nodejs-latest-release`. */
  name: string;
  /** One line, at most 60 characters: what it gets or does. */
  description: string;
  /** Sites it is for, such as `nodejs.org`; empty for any. */
  domains: string[];
  /** The skill itself, in Markdown: when to use it, its inputs, and the steps or program. */
  body: string;
  status: SkillStatus;
  successCount: number;
  failCount: number;
  /** Failures since the last success. */
  failStreak: number;
  avgDurationMs: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export const DESCRIPTION_MAX = 60;
export const BODY_MAX = 6_000;
export const INDEX_CAP = 15;
/** Failures in a row that archive a skill. */
export const FAIL_LIMIT = 2;

export function skillName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export async function listSkills(): Promise<Skill[]> {
  return (await db()).getAll('skills');
}

export async function getSkill(name: string): Promise<Skill | undefined> {
  return (await db()).get('skills', skillName(name));
}

export async function putSkill(skill: Skill): Promise<void> {
  await (await db()).put('skills', skill);
}

/** Creates a skill, or updates the one of the same name in place (a new version, its health kept). */
export async function saveSkill(
  input: Pick<Skill, 'name' | 'description' | 'body'> & Partial<Pick<Skill, 'domains' | 'status'>>,
  now = new Date(),
): Promise<Skill> {
  const name = skillName(input.name);
  const old = await getSkill(name);
  const at = now.toISOString();
  const skill: Skill = {
    successCount: 0,
    failCount: 0,
    avgDurationMs: 0,
    createdAt: at,
    ...old,
    name,
    description: input.description.trim().slice(0, DESCRIPTION_MAX),
    domains: (input.domains ?? old?.domains ?? []).map(d => d.toLowerCase().replace(/^www\./, '')).slice(0, 8),
    body: input.body.trim().slice(0, BODY_MAX),
    // A patched skill is offered again: the patch is the fix.
    status: input.status ?? (old?.status === 'archived' ? 'draft' : (old?.status ?? 'draft')),
    failStreak: old?.status === 'archived' ? 0 : (old?.failStreak ?? 0),
    updatedAt: at,
    version: (old?.version ?? 0) + 1,
  };
  await putSkill(skill);
  return skill;
}

export async function archiveSkill(name: string): Promise<boolean> {
  const skill = await getSkill(name);
  if (!skill) return false;
  await putSkill({ ...skill, status: 'archived', updatedAt: new Date().toISOString() });
  return true;
}

/** A run that used the skill ended: success verifies it, failures in a row archive it. */
export async function recordSkillUse(name: string, ok: boolean, ms: number): Promise<Skill | undefined> {
  const skill = await getSkill(name);
  if (!skill) return undefined;
  const runs = skill.successCount + skill.failCount;
  const next: Skill = ok
    ? {
        ...skill,
        successCount: skill.successCount + 1,
        failStreak: 0,
        status: skill.status === 'archived' ? 'archived' : 'verified',
        avgDurationMs: Math.round((skill.avgDurationMs * runs + ms) / (runs + 1)),
      }
    : { ...skill, failCount: skill.failCount + 1, failStreak: skill.failStreak + 1 };
  if (!ok && next.failStreak >= FAIL_LIMIT) next.status = 'archived';
  await putSkill(next);
  return next;
}

const hostMatches = (domains: string[], sites: string[]) =>
  domains.some(d => sites.some(s => s === d || s.endsWith(`.${d}`) || d.endsWith(`.${s}`)));

/**
 * The skills to list for a run: not archived, matched by the run's sites and by the words of its task, best first, at
 * most INDEX_CAP. A skill for other sites is listed only when the task's words match it well.
 */
export function matchSkills(skills: Skill[], input: { sites: string[]; task: string }, cap = INDEX_CAP): Skill[] {
  const words = new Set(terms(input.task));
  const scored = skills
    .filter(s => s.status !== 'archived')
    .map(s => {
      const own = new Set(terms(`${s.name.replace(/-/g, ' ')} ${s.description} ${s.domains.join(' ')}`));
      let overlap = 0;
      for (const w of words) if (own.has(w)) overlap++;
      const site = s.domains.length && hostMatches(s.domains, input.sites) ? 3 : 0;
      const health = s.status === 'verified' ? 0.5 : 0;
      return { s, score: site + overlap + health, overlap, site };
    })
    .filter(x => x.site > 0 || x.overlap >= 2 || (x.overlap >= 1 && !x.s.domains.length));
  scored.sort((a, b) => b.score - a.score || b.s.successCount - a.s.successCount);
  return scored.slice(0, cap).map(x => x.s);
}

/** Removes a skill for good (Settings → Learning). */
export async function deleteSkill(name: string): Promise<void> {
  await (await db()).delete('skills', skillName(name));
}

/** Brings an archived skill back as a draft. */
export async function restoreSkill(name: string): Promise<void> {
  const skill = await getSkill(name);
  if (skill) await putSkill({ ...skill, status: 'draft', failStreak: 0, updatedAt: new Date().toISOString() });
}
