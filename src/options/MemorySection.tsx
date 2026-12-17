// Settings → Memory: what the agent keeps across conversations. The custom instructions the user writes; the facts
// about the user that the user confirmed on a card; and what the agent learned on each site (notes and procedures).
// Each store can be listed, edited and deleted here, and switched off.
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, settingsStorage } from '@src/store/settings';
import { CUSTOM_INSTRUCTIONS_MAX } from '@src/store/types';
import {
  DEFAULT_SWITCHES,
  NOTE_TEXT_MAX,
  PROFILE_TEXT_MAX,
  addProfileItem,
  editProfileItem,
  editSiteNote,
  forgetSite,
  memorySwitchesStorage,
  profileStorage,
  removeProcedure,
  removeProfileItem,
  removeSiteNote,
  siteMemoryStorage,
} from '@src/store/memory';
import type { MemorySwitches, ProcedureStep, ProfileItem, SiteMemories } from '@src/store/memory';
import { Button, Input, Switch } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import { SettingsCard, SettingsRow } from './SettingsCard';

/**
 * Custom instructions: edited here only, kept as typed and saved after a pause or on leaving the field, so the stored
 * value never moves the caret.
 */
function CustomInstructions() {
  const settings = useStorage(settingsStorage, DEFAULT_SETTINGS);
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const value = draft ?? settings.customInstructions;
  const save = (text: string) => {
    clearTimeout(timer.current);
    void settingsStorage.set(s => ({ ...s, customInstructions: text })).then(() => setSaved(true));
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <SettingsCard
      title={t('agent.instructions')}
      description={t('agent.instructionsHint')}
      className="flex flex-col gap-2">
      <textarea
        aria-label={t('agent.instructions')}
        value={value}
        rows={6}
        maxLength={CUSTOM_INSTRUCTIONS_MAX}
        className="rounded-lg border border-nb-border bg-nb-bg px-3 py-2 text-[15px] leading-relaxed focus:border-nb-accent focus:outline-none focus:ring-2 focus:ring-nb-accent/25"
        onChange={e => {
          const text = e.target.value;
          setDraft(text);
          setSaved(false);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => save(text), 600);
        }}
        onBlur={() => draft !== null && draft !== settings.customInstructions && save(draft)}
      />
      <p className="text-sm text-nb-muted">
        {t('agent.instructionsCount', {
          count: value.length.toLocaleString(),
          max: CUSTOM_INSTRUCTIONS_MAX.toLocaleString(),
        })}
        {saved && draft !== null && draft === settings.customInstructions ? ` · ${t('agent.instructionsSaved')}` : ''}
      </p>
    </SettingsCard>
  );
}

/** The three stores' switches. Off: the agent neither reads nor writes that store; what is kept stays until deleted. */
function MemorySwitchesCard() {
  const switches = useStorage(memorySwitchesStorage, DEFAULT_SWITCHES);
  const row = (key: keyof MemorySwitches, label: string, description: string) => (
    <SettingsRow label={label} description={description}>
      <Switch
        aria-label={label}
        checked={switches[key]}
        onChange={on => void memorySwitchesStorage.set(s => ({ ...s, [key]: on }))}
      />
    </SettingsRow>
  );
  return (
    <SettingsCard title={t('memory.switches')} description={t('memory.switchesHint')} className="flex flex-col gap-6">
      {row('profile', t('memory.profile'), t('memory.profileSwitchHint'))}
      {row('recall', t('memory.recall'), t('memory.recallSwitchHint'))}
      {row('sites', t('memory.sites'), t('memory.sitesSwitchHint'))}
    </SettingsCard>
  );
}

/** A line of text edited in place: saved on leaving the field or on Enter; emptied, it is deleted. */
function EditableLine({
  value,
  label,
  max,
  onSave,
}: {
  value: string;
  label: string;
  max: number;
  onSave: (text: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    if (draft !== null && draft !== value) onSave(draft);
    setDraft(null);
  };
  return (
    <Input
      aria-label={label}
      value={draft ?? value}
      maxLength={max}
      className="min-w-0 flex-1"
      onChange={e => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={e => {
        if (e.key === 'Enter') save();
        if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}

const NO_ITEMS: ProfileItem[] = [];

function sourceLabel(item: ProfileItem): string {
  if (item.edited) return t('memory.sourceSettings');
  return t(item.source === 'page' ? 'memory.sourcePage' : 'memory.sourceUser');
}

/** What Wren remembers about the user: each fact with where it came from, editable and deletable, and a way to add one. */
function ProfileCard() {
  const items = useStorage(profileStorage, NO_ITEMS);
  const [adding, setAdding] = useState('');
  const add = () => {
    if (!adding.trim()) return;
    void profileStorage.set(prev => addProfileItem(prev, { text: adding, source: 'user', edited: true }, Date.now()));
    setAdding('');
  };
  return (
    <SettingsCard title={t('memory.profile')} description={t('memory.profileHint')} className="flex flex-col gap-3">
      {items.length ? (
        <ul className="flex flex-col divide-y divide-nb-border/70" aria-label={t('memory.profile')}>
          {items.map(item => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <EditableLine
                value={item.text}
                label={t('memory.fact')}
                max={PROFILE_TEXT_MAX}
                onSave={text => void profileStorage.set(prev => editProfileItem(prev, item.id, text, Date.now()))}
              />
              <span className="rounded-full bg-nb-surface px-2 py-0.5 text-xs text-nb-muted">{sourceLabel(item)}</span>
              <Button variant="ghost" onClick={() => void profileStorage.set(prev => removeProfileItem(prev, item.id))}>
                {t('memory.delete')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-nb-muted">{t('memory.profileEmpty')}</p>
      )}
      <form
        className="flex gap-2"
        onSubmit={e => {
          e.preventDefault();
          add();
        }}>
        <Input
          aria-label={t('memory.addFact')}
          placeholder={t('memory.addFactPlaceholder')}
          value={adding}
          maxLength={PROFILE_TEXT_MAX}
          className="min-w-0 flex-1"
          onChange={e => setAdding(e.target.value)}
        />
        <Button type="submit">{t('memory.add')}</Button>
      </form>
      {items.length ? (
        <Button className="self-start" variant="danger" onClick={() => void profileStorage.set([])}>
          {t('memory.forgetAll')}
        </Button>
      ) : null}
    </SettingsCard>
  );
}

function stepLine(s: ProcedureStep): string {
  if (s.action === 'navigate') return `navigate ${s.url ?? ''}`;
  if (s.action === 'press') return `press ${s.keys ?? ''}${s.target ? ` · ${s.target}` : ''}`;
  return `${s.action} ${s.target ?? ''}${s.value !== undefined ? ` ← ${s.value}` : ''}`;
}

const NO_SITES: SiteMemories = {};

/** What the agent learned on each site: notes (editable) and procedures (with their steps), newest site first. */
function SiteMemoryCard() {
  const sites = useStorage(siteMemoryStorage, NO_SITES);
  const touched = (site: string) =>
    Math.max(0, ...sites[site].notes.map(n => n.at), ...sites[site].procedures.map(p => p.lastUsedAt));
  const names = Object.keys(sites).sort((a, b) => touched(b) - touched(a));
  return (
    <SettingsCard title={t('memory.sites')} description={t('memory.sitesHint')} className="flex flex-col gap-3">
      {names.length ? (
        <>
          <ul className="flex flex-col divide-y divide-nb-border/70" aria-label={t('memory.sites')}>
            {names.map(site => {
              const m = sites[site];
              return (
                <li key={site} className="flex flex-col gap-2 py-3">
                  <div className="flex items-center gap-3">
                    <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{site}</span>
                    <Button variant="ghost" onClick={() => void siteMemoryStorage.set(prev => forgetSite(prev, site))}>
                      {t('memory.forgetSite')}
                    </Button>
                  </div>
                  {m.notes.map(n => (
                    <div key={n.id} className="flex items-center gap-2 pl-3">
                      <span className="text-xs text-nb-muted">{t('memory.note')}</span>
                      <EditableLine
                        value={n.text}
                        label={t('memory.note')}
                        max={NOTE_TEXT_MAX}
                        onSave={text =>
                          void siteMemoryStorage.set(prev => editSiteNote(prev, site, n.id, text, Date.now()))
                        }
                      />
                      <Button
                        variant="ghost"
                        onClick={() => void siteMemoryStorage.set(prev => removeSiteNote(prev, site, n.id))}>
                        {t('memory.delete')}
                      </Button>
                    </div>
                  ))}
                  {m.procedures.map(p => (
                    <div key={p.id} className="flex items-start gap-2 pl-3">
                      <details className="min-w-0 flex-1 text-sm">
                        <summary className="cursor-pointer">
                          {t('memory.procedure', { task: p.task })}
                          <span className="ml-2 text-xs text-nb-muted">
                            {t('memory.procedureStats', { successes: p.successes, failures: p.failures })}
                          </span>
                        </summary>
                        <ol className="mt-1 list-decimal pl-6 font-mono text-[12px] text-nb-muted">
                          {p.steps.map((s, i) => (
                            <li key={i} className="break-words">
                              {stepLine(s)}
                            </li>
                          ))}
                        </ol>
                      </details>
                      <Button
                        variant="ghost"
                        onClick={() => void siteMemoryStorage.set(prev => removeProcedure(prev, site, p.id))}>
                        {t('memory.delete')}
                      </Button>
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
          <Button className="self-start" variant="danger" onClick={() => void siteMemoryStorage.set({})}>
            {t('memory.forgetAllSites')}
          </Button>
        </>
      ) : (
        <p className="text-sm text-nb-muted">{t('memory.sitesEmpty')}</p>
      )}
    </SettingsCard>
  );
}

export function MemorySection() {
  return (
    <div className="flex flex-col gap-6">
      <h2 className="sr-only">{t('settings.nav.memory')}</h2>
      <CustomInstructions />
      <ProfileCard />
      <SiteMemoryCard />
      <MemorySwitchesCard />
    </div>
  );
}
