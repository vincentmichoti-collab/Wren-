// Settings → Learning: what Wren taught itself and what it runs on its own. Learned skills (view, archive, restore,
// delete), the agent's notebook (edit), scheduled jobs and watches (delete), and the measured tool times (clear).
// Everything here is the user's to inspect and undo; nothing on this page calls a model.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@src/ui/components';
import { t } from '@src/ui/i18n';
import { useStorage } from '@src/ui/hooks';
import { deleteSkill, archiveSkill, listSkills, restoreSkill } from '@src/store/skills';
import type { Skill } from '@src/store/skills';
import { NOTEBOOK_MAX, notebookStorage } from '@src/store/notebook';
import { JOB_ALARM_PREFIX, jobsStorage } from '@src/store/jobs';
import type { Job } from '@src/store/jobs';
import { toolStatsStorage } from '@src/store/tool-stats';
import type { ToolStats } from '@src/store/tool-stats';
import { SettingsCard } from './SettingsCard';

const ROW = 'flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5';
const BADGE = 'rounded-full px-2 py-0.5 text-xs';
const STATUS = {
  draft: 'learn.status.draft',
  verified: 'learn.status.verified',
  archived: 'learn.status.archived',
} as const;

function SkillsCard() {
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => {
    void listSkills()
      .then(all => setSkills(all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))))
      .catch(() => setSkills([]));
  }, []);
  useEffect(load, [load]);
  const act = (fn: () => Promise<unknown>) => void fn().then(load);
  return (
    <SettingsCard title={t('learn.skills')} description={t('learn.skillsHint')} className="flex flex-col gap-3">
      {skills?.length ? (
        <ul className="flex flex-col divide-y divide-nb-border/70" aria-label={t('learn.skills')}>
          {skills.map(s => (
            <li key={s.name} className="flex flex-col">
              <div className={ROW}>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col text-left"
                  aria-expanded={open === s.name}
                  onClick={() => setOpen(open === s.name ? null : s.name)}>
                  <span className="truncate font-mono text-[13px]">{s.name}</span>
                  <span className="text-xs text-nb-muted">
                    {s.description} ·{' '}
                    {t('learn.health', { ok: s.successCount, failed: s.failCount, version: s.version })}
                    {s.domains.length ? ` · ${s.domains.join(', ')}` : ''}
                  </span>
                </button>
                <span
                  className={`${BADGE} ${
                    s.status === 'verified'
                      ? 'bg-nb-accent/15 text-nb-accent-strong'
                      : s.status === 'archived'
                        ? 'bg-nb-surface text-nb-muted'
                        : 'bg-nb-surface text-nb-fg'
                  }`}>
                  {t(STATUS[s.status])}
                </span>
                {s.status === 'archived' ? (
                  <Button variant="ghost" onClick={() => act(() => restoreSkill(s.name))}>
                    {t('learn.restore')}
                  </Button>
                ) : (
                  <Button variant="ghost" onClick={() => act(() => archiveSkill(s.name))}>
                    {t('learn.archive')}
                  </Button>
                )}
                <Button variant="ghost" onClick={() => act(() => deleteSkill(s.name))}>
                  {t('learn.delete')}
                </Button>
              </div>
              {open === s.name ? (
                <pre className="mb-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-nb-surface p-3 text-xs">
                  {s.body}
                </pre>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-nb-muted">{skills ? t('learn.skillsEmpty') : '…'}</p>
      )}
    </SettingsCard>
  );
}

function NotebookCard() {
  const saved = useStorage(notebookStorage, '');
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? saved;
  return (
    <SettingsCard title={t('learn.notebook')} description={t('learn.notebookHint')} className="flex flex-col gap-2">
      <textarea
        aria-label={t('learn.notebook')}
        value={value}
        rows={8}
        maxLength={NOTEBOOK_MAX}
        className="rounded-lg border border-nb-border bg-nb-bg px-3 py-2 font-mono text-[13px] leading-relaxed focus:border-nb-accent focus:outline-none focus:ring-2 focus:ring-nb-accent/25"
        onChange={e => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== saved) void notebookStorage.set(draft).then(() => setDraft(null));
        }}
      />
      <p className="text-sm text-nb-muted">
        {t('learn.notebookCount', { count: value.length.toLocaleString(), max: NOTEBOOK_MAX.toLocaleString() })}
      </p>
    </SettingsCard>
  );
}

const NO_JOBS: Job[] = [];

function JobsCard() {
  const jobs = useStorage(jobsStorage, NO_JOBS);
  const remove = (id: string) => {
    void jobsStorage.set(prev => prev.filter(j => j.id !== id));
    void chrome.alarms?.clear(`${JOB_ALARM_PREFIX}${id}`);
  };
  return (
    <SettingsCard title={t('learn.jobs')} description={t('learn.jobsHint')} className="flex flex-col gap-3">
      {jobs.length ? (
        <ul className="flex flex-col divide-y divide-nb-border/70" aria-label={t('learn.jobs')}>
          {jobs.map(j => (
            <li key={j.id} className={ROW}>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm">{j.task}</span>
                <span className="text-xs text-nb-muted">
                  {j.everyMinutes
                    ? t('learn.every', { minutes: j.everyMinutes })
                    : t('learn.once', { when: new Date(j.at ?? 0).toLocaleString() })}
                  {j.lastRunAt ? ` · ${t('learn.lastRun', { when: new Date(j.lastRunAt).toLocaleString() })}` : ''}
                </span>
              </div>
              <span className={`${BADGE} bg-nb-surface text-nb-fg`}>
                {t(j.kind === 'watch' ? 'learn.watch' : 'learn.task')}
              </span>
              <Button variant="ghost" onClick={() => remove(j.id)}>
                {t('learn.delete')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-nb-muted">{t('learn.jobsEmpty')}</p>
      )}
    </SettingsCard>
  );
}

const NO_STATS: ToolStats = {};
const SHOWN = 40;

function MeasuredCard() {
  const stats = useStorage(toolStatsStorage, NO_STATS);
  const rows = Object.values(stats).sort((a, b) => b.calls - a.calls);
  return (
    <SettingsCard title={t('learn.measured')} description={t('learn.measuredHint')} className="flex flex-col gap-3">
      {rows.length ? (
        <>
          <table className="w-full text-left text-xs">
            <thead className="text-nb-muted">
              <tr>
                <th className="py-1 font-normal">{t('learn.site')}</th>
                <th className="py-1 font-normal">{t('learn.tool')}</th>
                <th className="py-1 text-right font-normal">{t('learn.time')}</th>
                <th className="py-1 text-right font-normal">{t('learn.worked')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-nb-border/70">
              {rows.slice(0, SHOWN).map(s => (
                <tr key={`${s.site}|${s.tool}`}>
                  <td className="py-1.5 font-mono">{s.site || '—'}</td>
                  <td className="py-1.5 font-mono">{s.tool}</td>
                  <td className="py-1.5 text-right">{s.ok ? `${(s.okMs / 1000).toFixed(1)} s` : '—'}</td>
                  <td className="py-1.5 text-right">
                    {s.ok}/{s.calls}
                    {s.ok < s.calls && s.lastError ? ` · ${s.lastError}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button className="self-start" onClick={() => void toolStatsStorage.set({})}>
            {t('learn.clear')}
          </Button>
        </>
      ) : (
        <p className="text-sm text-nb-muted">{t('learn.measuredEmpty')}</p>
      )}
    </SettingsCard>
  );
}

export function LearningSection() {
  return (
    <div className="flex flex-col gap-6">
      <SkillsCard />
      <NotebookCard />
      <JobsCard />
      <MeasuredCard />
    </div>
  );
}
