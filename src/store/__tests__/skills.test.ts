import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { closeDb } from '../db';
import { getSkill, matchSkills, recordSkillUse, saveSkill } from '../skills';
import type { Skill } from '../skills';

const body = 'Use run_code: fetch https://nodejs.org/dist/index.json, take the first entry with lts set.';

describe('learned skills', () => {
  afterEach(async () => {
    await closeDb();
    globalThis.indexedDB = new IDBFactory();
  });

  it('patches in place and keeps health', async () => {
    await saveSkill({ name: 'NodeJS latest release', description: 'Latest stable Node.js version and date', body });
    await recordSkillUse('nodejs-latest-release', true, 1200);
    const patched = await saveSkill({ name: 'nodejs-latest-release', description: 'x', body: `${body} Check lts.` });
    expect(patched.version).toBe(2);
    expect(patched.successCount).toBe(1);
    expect(patched.status).toBe('verified');
  });

  it('archives a skill after two failures in a row, and a patch brings it back', async () => {
    await saveSkill({ name: 'a-skill', description: 'Something', body });
    await recordSkillUse('a-skill', false, 10);
    expect((await getSkill('a-skill'))?.status).toBe('draft');
    await recordSkillUse('a-skill', false, 10);
    expect((await getSkill('a-skill'))?.status).toBe('archived');
    expect((await saveSkill({ name: 'a-skill', description: 'Something', body })).status).toBe('draft');
  });

  it('matches by site and by the task words', () => {
    const base = {
      body,
      status: 'verified',
      successCount: 1,
      failCount: 0,
      failStreak: 0,
      avgDurationMs: 0,
      createdAt: '',
      updatedAt: '',
      version: 1,
    } as const;
    const skills: Skill[] = [
      {
        ...base,
        name: 'nodejs-latest-release',
        description: 'Latest stable Node.js version and release date',
        domains: ['nodejs.org'],
      },
      { ...base, name: 'gmail-unread', description: 'Unread count in Gmail', domains: ['mail.google.com'] },
      { ...base, name: 'old', description: 'Latest stable Node.js', domains: [], status: 'archived' },
    ];
    expect(
      matchSkills(skills, { sites: [], task: 'What is the latest stable version of Node.js?' }).map(s => s.name),
    ).toEqual(['nodejs-latest-release']);
    expect(matchSkills(skills, { sites: ['mail.google.com'], task: 'check my inbox' }).map(s => s.name)).toEqual([
      'gmail-unread',
    ]);
  });
});
