// Skills: the ones installed (Yours) and the ones skill repositories offer (Discover), with create, upload and GitHub.
import { useEffect, useMemo, useState } from 'react';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import { Button, Field, Input, Notice } from '@src/ui/components';
import { CloseIcon, CodeIcon, ScrollIcon, TrashIcon } from '@src/ui/icons';
import { customizeStorage } from '@src/customize/store';
import { EMPTY_STATE } from '@src/customize/types';
import type { Skill } from '@src/customize/types';
import { listRepoSkills } from '@src/customize/discover';
import type { CatalogSkill } from '@src/customize/discover';
import { label } from '@src/customize/github';
import {
  addSkillRepo,
  createSkill,
  installSkillFromGitHub,
  installSkillUpload,
  removeSkill,
  removeSkillRepo,
  setSkillEnabled,
  updateSkill,
} from '@src/customize/actions';
import { isSkillName, toSkillName } from '@src/customize/skill-md';
import { Empty, Grid, ItemCard, Loading, SectionHeader, Sheet, Tile, matches, textArea } from './parts';
import type { ViewProps } from './types';

export function sourceLine(
  s: { kind: string; label?: string; pluginId?: string },
  plugins: Array<{ id: string; name: string }>,
) {
  if (s.pluginId) return t('customize.fromPlugin', { name: plugins.find(p => p.id === s.pluginId)?.name ?? '' });
  if (s.kind === 'created') return t('customize.byYou');
  if (s.kind === 'upload') return t('customize.uploaded', { name: s.label ?? '' });
  return s.label ?? s.kind;
}

export function SkillsView({ mode, search, filter, sort, adding, setAdding, flash }: ViewProps) {
  const state = useStorage(customizeStorage, EMPTY_STATE);
  const [open, setOpen] = useState<Skill | null>(null);
  const live = open ? (state.skills.find(s => s.id === open.id) ?? null) : null;

  const yours = useMemo(() => {
    const list = state.skills.filter(
      s =>
        matches(search, s.name, s.description) && (filter === 'all' || (filter === 'enabled' ? s.enabled : !s.enabled)),
    );
    return [...list].sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name) : b.installedAt.localeCompare(a.installedAt),
    );
  }, [state.skills, search, filter, sort]);

  return (
    <>
      {mode === 'yours' ? (
        yours.length ? (
          <Grid>
            {yours.map(s => (
              <ItemCard
                key={s.id}
                name={s.name}
                description={s.description}
                meta={sourceLine(s.source, state.plugins)}
                tile={
                  <Tile
                    name={s.name}
                    icon={Object.keys(s.files).length ? <CodeIcon size={22} /> : <ScrollIcon size={22} />}
                  />
                }
                action={{ kind: 'switch', checked: s.enabled, onChange: v => void setSkillEnabled(s.id, v) }}
                onOpen={() => setOpen(s)}
              />
            ))}
          </Grid>
        ) : (
          <Empty
            title={state.skills.length ? t('customize.noMatch') : t('customize.skills.emptyTitle')}
            body={t('customize.skills.emptyBody')}
            action={
              <Button variant="primary" onClick={() => setAdding('create')}>
                {t('customize.skills.create')}
              </Button>
            }
          />
        )
      ) : (
        <DiscoverSkills repos={state.skillRepos} installed={state.skills} search={search} flash={flash} />
      )}

      <SkillSheet skill={live} onClose={() => setOpen(null)} flash={flash} plugins={state.plugins} />
      <CreateSkillSheet open={adding === 'create'} onClose={() => setAdding(null)} flash={flash} />
      <Sheet open={adding === 'upload'} onClose={() => setAdding(null)} title={t('customize.skills.upload')}>
        <p className="text-[14px] text-nb-muted">{t('customize.skills.uploadHint')}</p>
        <input
          type="file"
          accept=".zip,.skill,.md"
          className="text-sm"
          onChange={e => {
            const file = e.target.files?.[0];
            if (!file) return;
            void installSkillUpload(file)
              .then(list => {
                flash(t('customize.skills.installed', { names: list.map(s => s.name).join(', ') }), 'ok');
                setAdding(null);
              })
              .catch((err: Error) => flash(err.message, 'error'));
          }}
        />
      </Sheet>
      <GitHubSheet
        open={adding === 'github'}
        onClose={() => setAdding(null)}
        title={t('customize.skills.github')}
        hint={t('customize.skills.githubHint')}
        placeholder="anthropics/skills/skills/pdf"
        onSubmit={async location => {
          const list = await installSkillFromGitHub(location);
          flash(t('customize.skills.installed', { names: list.map(s => s.name).join(', ') }), 'ok');
        }}
      />
      <SourcesSheet
        open={adding === 'sources'}
        onClose={() => setAdding(null)}
        title={t('customize.skills.sources')}
        hint={t('customize.skills.sourcesHint')}
        items={state.skillRepos.map(r => ({ id: r, label: r }))}
        onAdd={addSkillRepo}
        onRemove={removeSkillRepo}
        placeholder="owner/repo"
      />
    </>
  );
}

function DiscoverSkills({
  repos,
  installed,
  search,
  flash,
}: {
  repos: string[];
  installed: Skill[];
  search: string;
  flash: ViewProps['flash'];
}) {
  return (
    <>
      {repos.length ? null : <Empty title={t('customize.skills.noSources')} body={t('customize.skills.sourcesHint')} />}
      {repos.map(repo => (
        <RepoSkills key={repo} repo={repo} installed={installed} search={search} flash={flash} />
      ))}
    </>
  );
}

function RepoSkills({
  repo,
  installed,
  search,
  flash,
}: {
  repo: string;
  installed: Skill[];
  search: string;
  flash: ViewProps['flash'];
}) {
  const [items, setItems] = useState<CatalogSkill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null);
    setError(null);
    listRepoSkills(repo).then(
      list => live && setItems(list),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [repo]);
  const shown = (items ?? []).filter(s => matches(search, s.name, s.description));
  const isInstalled = (s: CatalogSkill) =>
    installed.some(k => k.source.label === label(s.location) || (k.name === s.name && k.source.url?.includes(s.repo)));
  return (
    <section>
      <SectionHeader
        title={t('customize.fromRepo', { repo })}
        count={items ? shown.length : undefined}
        onShowAll={shown.length > 6 ? () => setAll(a => !a) : undefined}
        showingAll={all}
      />
      {error ? <Notice tone="error">{error}</Notice> : null}
      {!items && !error ? <Loading text={t('customize.loading')} /> : null}
      {items ? (
        <Grid>
          {(all || search ? shown : shown.slice(0, 6)).map(s => (
            <ItemCard
              key={s.key}
              name={s.name}
              description={s.description}
              meta={s.repo}
              tile={<Tile name={s.name} icon={<CodeIcon size={22} />} />}
              action={
                isInstalled(s)
                  ? { kind: 'added' }
                  : {
                      kind: 'add',
                      busy: busy === s.key,
                      onAdd: () => {
                        setBusy(s.key);
                        void installSkillFromGitHub(s.location)
                          .then(() => flash(t('customize.skills.installed', { names: s.name }), 'ok'))
                          .catch((e: Error) => flash(e.message, 'error'))
                          .finally(() => setBusy(null));
                      },
                    }
              }
            />
          ))}
        </Grid>
      ) : null}
    </section>
  );
}

function SkillSheet({
  skill,
  onClose,
  flash,
  plugins,
}: {
  skill: Skill | null;
  onClose: () => void;
  flash: ViewProps['flash'];
  plugins: Array<{ id: string; name: string }>;
}) {
  const [draft, setDraft] = useState<Skill | null>(null);
  useEffect(() => setDraft(skill), [skill?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!skill || !draft)
    return (
      <Sheet open={false} onClose={onClose} title="">
        {null}
      </Sheet>
    );
  const changed = draft.name !== skill.name || draft.description !== skill.description || draft.body !== skill.body;
  const files = Object.keys(skill.files);
  return (
    <Sheet open onClose={onClose} title={skill.name} wide>
      <p className="text-[13px] text-nb-muted">{sourceLine(skill.source, plugins)}</p>
      <Field label={t('customize.field.name')}>
        <Input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </Field>
      <Field label={t('customize.field.description')} hint={t('customize.skills.descriptionHint')}>
        <Input value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} />
      </Field>
      <Field label={t('customize.field.instructions')}>
        <textarea
          className={`${textArea} min-h-64`}
          value={draft.body}
          onChange={e => setDraft({ ...draft, body: e.target.value })}
        />
      </Field>
      {files.length ? (
        <div>
          <p className="mb-1 text-xs font-medium text-nb-muted">
            {t('customize.skills.files', { count: files.length })}
          </p>
          <ul className="max-h-32 overflow-y-auto rounded-lg border border-nb-border bg-nb-surface/50 p-2 font-mono text-[12px]">
            {files.map(f => (
              <li key={f} className="truncate">
                {f}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={!changed || !isSkillName(toSkillName(draft.name))}
          onClick={() =>
            void updateSkill({ ...draft, name: toSkillName(draft.name) }).then(() => flash(t('customize.saved'), 'ok'))
          }>
          {t('customize.save')}
        </Button>
        <span className="flex-1" />
        <Button
          variant="danger"
          onClick={() => {
            if (!confirm(t('customize.confirmRemove', { name: skill.name }))) return;
            void removeSkill(skill.id).then(onClose);
          }}>
          <span className="flex items-center gap-1.5">
            <TrashIcon size={14} />
            {t('customize.remove')}
          </span>
        </Button>
      </div>
    </Sheet>
  );
}

function CreateSkillSheet({ open, onClose, flash }: { open: boolean; onClose: () => void; flash: ViewProps['flash'] }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const valid = isSkillName(toSkillName(name)) && description.trim() && body.trim();
  return (
    <Sheet open={open} onClose={onClose} title={t('customize.skills.create')} wide>
      <Field label={t('customize.field.name')} hint={name ? `/${toSkillName(name)}` : t('customize.skills.nameHint')}>
        <Input value={name} onChange={e => setName(e.target.value)} placeholder="weekly-report" />
      </Field>
      <Field label={t('customize.field.description')} hint={t('customize.skills.descriptionHint')}>
        <Input value={description} onChange={e => setDescription(e.target.value)} />
      </Field>
      <Field label={t('customize.field.instructions')}>
        <textarea
          className={`${textArea} min-h-56`}
          value={body}
          onChange={e => setBody(e.target.value)}
          placeholder={t('customize.skills.bodyPlaceholder')}
        />
      </Field>
      <div>
        <Button
          variant="primary"
          disabled={!valid}
          onClick={() =>
            void createSkill({ name, description, body }).then(s => {
              flash(t('customize.skills.installed', { names: s.name }), 'ok');
              setName('');
              setDescription('');
              setBody('');
              onClose();
            })
          }>
          {t('customize.skills.create')}
        </Button>
      </div>
    </Sheet>
  );
}

export function GitHubSheet({
  open,
  onClose,
  title,
  hint,
  placeholder,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  hint: string;
  placeholder: string;
  onSubmit: (location: string) => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <p className="text-[14px] text-nb-muted">{hint}</p>
      <Input value={value} onChange={e => setValue(e.target.value)} placeholder={placeholder} />
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div>
        <Button
          variant="primary"
          disabled={!value.trim() || busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            onSubmit(value.trim())
              .then(() => {
                setValue('');
                onClose();
              })
              .catch((e: Error) => setError(e.message))
              .finally(() => setBusy(false));
          }}>
          {busy ? t('customize.installing') : t('customize.install')}
        </Button>
      </div>
    </Sheet>
  );
}

export function SourcesSheet({
  open,
  onClose,
  title,
  hint,
  items,
  onAdd,
  onRemove,
  placeholder,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  hint: string;
  items: Array<{ id: string; label: string }>;
  onAdd: (location: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  placeholder: string;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <p className="text-[14px] text-nb-muted">{hint}</p>
      <ul className="flex flex-col gap-1">
        {items.map(i => (
          <li key={i.id} className="flex items-center gap-2 rounded-lg border border-nb-border px-3 py-1.5 text-[14px]">
            <span className="flex-1 truncate font-mono text-[13px]">{i.label}</span>
            <button
              type="button"
              aria-label={t('customize.removeNamed', { name: i.label })}
              className="rounded p-1 text-nb-muted hover:bg-nb-surface hover:text-nb-fg"
              onClick={() => void onRemove(i.id)}>
              <CloseIcon size={14} />
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Input className="flex-1" value={value} onChange={e => setValue(e.target.value)} placeholder={placeholder} />
        <Button
          onClick={() =>
            void onAdd(value)
              .then(() => {
                setValue('');
                setError(null);
              })
              .catch((e: Error) => setError(e.message))
          }>
          {t('customize.add')}
        </Button>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
    </Sheet>
  );
}
