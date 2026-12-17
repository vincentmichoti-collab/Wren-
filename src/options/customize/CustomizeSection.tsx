// Settings → Customize: Skills, Connectors and Plugins, each with Yours and Discover, a search, a filter, a sort and an
// Add menu. The page writes the Customize store; the agent reads it at the start of every run.
import { useEffect, useState } from 'react';
import { t } from '@src/ui/i18n';
import { Notice } from '@src/ui/components';
import { ChevronIcon, FilterIcon, PlusIcon, SearchIcon, SortIcon } from '@src/ui/icons';
import { MenuButton, Pills, Segmented } from './parts';
import { SkillsView } from './SkillsView';
import { ConnectorsView } from './ConnectorsView';
import { PluginsView } from './PluginsView';
import type { Filter, Mode, Sort, ViewProps } from './types';

type Tab = 'skills' | 'connectors' | 'plugins';

const ADD_ITEMS: Record<Tab, Array<{ id: string; label: () => string; separator?: boolean }>> = {
  skills: [
    { id: 'create', label: () => t('customize.skills.create') },
    { id: 'upload', label: () => t('customize.skills.upload') },
    { id: 'github', label: () => t('customize.skills.github') },
    { id: 'sources', label: () => t('customize.skills.sources'), separator: true },
  ],
  connectors: [
    { id: 'remote', label: () => t('customize.connectors.addCustom') },
    { id: 'local', label: () => t('customize.connectors.addLocal'), separator: true },
    { id: 'json', label: () => t('customize.connectors.importJson') },
  ],
  plugins: [
    { id: 'github', label: () => t('customize.plugins.github') },
    { id: 'upload', label: () => t('customize.plugins.upload') },
    { id: 'markets', label: () => t('customize.plugins.markets'), separator: true },
  ],
};

/** The tab and mode the address names (`#customize?tab=connectors&mode=discover`), so a link opens the right view. */
function fromHash(): { tab: Tab; mode: Mode } {
  const query = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const tab = query.get('tab');
  return {
    tab: tab === 'connectors' || tab === 'plugins' ? tab : 'skills',
    mode: query.get('mode') === 'discover' ? 'discover' : 'yours',
  };
}

export function CustomizeSection() {
  const [tab, setTab] = useState<Tab>(() => fromHash().tab);
  const [mode, setMode] = useState<Mode>(() => fromHash().mode);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('recent');
  const [adding, setAdding] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'error' | 'info' } | null>(null);

  useEffect(() => {
    history.replaceState(null, '', `#customize?tab=${tab}&mode=${mode}`);
  }, [tab, mode]);
  useEffect(() => {
    if (!message || message.tone === 'error') return;
    const timer = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  useEffect(() => setFilter('all'), [tab, mode]);
  // A link to another tab of this page changes only the hash.
  useEffect(() => {
    const onHash = () => {
      const next = fromHash();
      setTab(next.tab);
      setMode(next.mode);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const flash: ViewProps['flash'] = (text, tone = 'info') => setMessage({ text, tone });
  // Connectors are one page: what is connected, then what can be added. No view switch, filters or sort to learn.
  const simple = tab === 'connectors';
  const effective: Mode = simple ? 'both' : mode;
  const props: ViewProps = { mode: effective, search, filter, sort, adding, setAdding, flash };

  const filters: Array<{ id: Filter; label: string }> =
    mode === 'discover'
      ? tab === 'connectors'
        ? [
            { id: 'all', label: t('customize.filter.all') },
            { id: 'remote', label: t('customize.connectors.remote') },
            { id: 'local', label: t('customize.connectors.local') },
          ]
        : []
      : [
          { id: 'all', label: t('customize.filter.all') },
          { id: 'enabled', label: t('customize.filter.enabled') },
          { id: 'disabled', label: t('customize.filter.disabled') },
          ...(tab === 'connectors'
            ? ([
                { id: 'remote', label: t('customize.connectors.remote') },
                { id: 'local', label: t('customize.connectors.local') },
              ] as const)
            : []),
        ];

  const iconButton =
    'flex size-9 items-center justify-center rounded-lg text-nb-fg/80 transition-colors hover:bg-nb-surface hover:text-nb-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent';

  return (
    <div className="flex flex-col">
      <h2 className="mb-6 font-serif text-[30px] font-normal leading-tight text-nb-fg">{t('customize.title')}</h2>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Pills
          label={t('customize.title')}
          value={tab}
          onChange={setTab}
          options={[
            { id: 'skills', label: t('customize.tab.skills') },
            { id: 'connectors', label: t('customize.tab.connectors') },
            { id: 'plugins', label: t('customize.tab.plugins') },
          ]}
        />
        <span aria-hidden className="mx-1 hidden h-6 border-l border-nb-border sm:block" />
        {simple ? null : (
          <Segmented
            label={t('customize.view')}
            value={mode}
            onChange={setMode}
            options={[
              { id: 'yours', label: t('customize.yours') },
              { id: 'discover', label: t('customize.discover') },
            ]}
          />
        )}
        <span className="hidden flex-1 xl:block" />
        <label className="relative flex min-w-40 flex-1 items-center xl:w-56 xl:flex-none">
          <SearchIcon size={16} className="pointer-events-none absolute left-3 text-nb-muted" />
          <span className="sr-only">{t('customize.search')}</span>
          <input
            type="search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={t('customize.search')}
            className="w-full rounded-lg border border-transparent bg-nb-surface py-1.5 pl-9 pr-3 text-[14px] placeholder:text-nb-muted focus:border-nb-border focus:bg-nb-bg focus:outline-none"
          />
        </label>
        {filters.length && !simple ? (
          <MenuButton
            label={t('customize.filter')}
            className={`${iconButton} ${filter !== 'all' ? 'bg-nb-surface text-nb-fg' : ''}`}
            button={<FilterIcon size={17} />}
            items={filters.map(f => ({
              id: f.id,
              label: f.label,
              checked: f.id === filter,
              onSelect: () => setFilter(f.id),
            }))}
          />
        ) : null}
        {mode === 'yours' && !simple ? (
          <MenuButton
            label={t('customize.sort')}
            className={iconButton}
            button={<SortIcon size={17} />}
            items={[
              {
                id: 'recent',
                label: t('customize.sort.recent'),
                checked: sort === 'recent',
                onSelect: () => setSort('recent'),
              },
              {
                id: 'name',
                label: t('customize.sort.name'),
                checked: sort === 'name',
                onSelect: () => setSort('name'),
              },
            ]}
          />
        ) : null}
        <MenuButton
          label={t('customize.add')}
          className="flex items-center gap-1.5 rounded-lg bg-nb-fg px-3 py-1.5 text-[14px] font-medium text-nb-bg shadow-sm transition-opacity hover:opacity-90"
          button={
            <>
              <PlusIcon size={15} />
              {t('customize.add')}
              <ChevronIcon size={13} className="opacity-70" />
            </>
          }
          items={ADD_ITEMS[tab].map(i => ({
            id: i.id,
            label: i.label(),
            separator: i.separator,
            onSelect: () => setAdding(i.id),
          }))}
        />
      </div>
      {message ? (
        <div className="mb-4" role="status">
          <Notice tone={message.tone === 'ok' ? 'ok' : message.tone === 'error' ? 'error' : 'info'}>
            <span className="flex items-start gap-2">
              <span className="flex-1">{message.text}</span>
              <button type="button" className="text-xs underline" onClick={() => setMessage(null)}>
                {t('common.close')}
              </button>
            </span>
          </Notice>
        </div>
      ) : null}
      {tab === 'skills' ? (
        <SkillsView {...props} />
      ) : tab === 'connectors' ? (
        <ConnectorsView {...props} />
      ) : (
        <PluginsView {...props} />
      )}
    </div>
  );
}
