// Plugins: bundles of skills, connectors and shortcuts. Yours lists the installed ones; Discover lists every plugin of
// the plugin marketplaces (Claude Code's marketplace.json format), installed from GitHub.
import { useEffect, useMemo, useState } from 'react';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import { Button, Notice } from '@src/ui/components';
import { PuzzleIcon, TrashIcon } from '@src/ui/icons';
import { customizeStorage } from '@src/customize/store';
import { EMPTY_STATE } from '@src/customize/types';
import type { Marketplace, Plugin } from '@src/customize/types';
import { listMarketplace } from '@src/customize/discover';
import type { CatalogPlugin } from '@src/customize/discover';
import { repoUrl } from '@src/customize/github';
import {
  addMarketplace,
  installPluginFromGitHub,
  installPluginUpload,
  removeMarketplace,
  setPluginEnabled,
  uninstallPlugin,
} from '@src/customize/actions';
import { Empty, Grid, ItemCard, Loading, SectionHeader, Sheet, Tile, matches } from './parts';
import { GitHubSheet, SourcesSheet } from './SkillsView';
import type { ViewProps } from './types';

function contents(p: Plugin): string {
  return [
    p.skillIds.length ? t('customize.plugins.skills', { count: p.skillIds.length }) : '',
    p.connectorIds.length ? t('customize.plugins.connectors', { count: p.connectorIds.length }) : '',
    p.shortcutIds.length ? t('customize.plugins.shortcuts', { count: p.shortcutIds.length }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function PluginsView({ mode, search, filter, sort, adding, setAdding, flash }: ViewProps) {
  const state = useStorage(customizeStorage, EMPTY_STATE);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = state.plugins.find(p => p.id === openId) ?? null;
  const yours = useMemo(() => {
    const list = state.plugins.filter(
      p =>
        matches(search, p.name, p.description) && (filter === 'all' || (filter === 'enabled' ? p.enabled : !p.enabled)),
    );
    return [...list].sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name) : b.installedAt.localeCompare(a.installedAt),
    );
  }, [state.plugins, search, filter, sort]);

  return (
    <>
      {mode === 'yours' ? (
        yours.length ? (
          <Grid>
            {yours.map(p => (
              <ItemCard
                key={p.id}
                name={p.name}
                description={p.description}
                meta={[contents(p), p.author ? t('customize.by', { name: p.author }) : ''].filter(Boolean).join(' · ')}
                tile={<Tile name={p.name} icon={<PuzzleIcon size={22} />} />}
                action={{ kind: 'switch', checked: p.enabled, onChange: v => void setPluginEnabled(p.id, v) }}
                onOpen={() => setOpenId(p.id)}
              />
            ))}
          </Grid>
        ) : (
          <Empty
            title={state.plugins.length ? t('customize.noMatch') : t('customize.plugins.emptyTitle')}
            body={t('customize.plugins.emptyBody')}
          />
        )
      ) : (
        <>
          {state.marketplaces.length ? null : (
            <Empty title={t('customize.plugins.noMarkets')} body={t('customize.plugins.marketsHint')} />
          )}
          {state.marketplaces.map(m => (
            <MarketSection key={m.id} market={m} installed={state.plugins} search={search} flash={flash} />
          ))}
        </>
      )}

      <PluginSheet plugin={open} onClose={() => setOpenId(null)} state={state} />
      <GitHubSheet
        open={adding === 'github'}
        onClose={() => setAdding(null)}
        title={t('customize.plugins.github')}
        hint={t('customize.plugins.githubHint')}
        placeholder="owner/repo/plugins/name"
        onSubmit={async location => {
          const p = await installPluginFromGitHub(location);
          flash(t('customize.plugins.installed', { name: p.name }), 'ok');
        }}
      />
      <Sheet open={adding === 'upload'} onClose={() => setAdding(null)} title={t('customize.plugins.upload')}>
        <p className="text-[14px] text-nb-muted">{t('customize.plugins.uploadHint')}</p>
        <input
          type="file"
          accept=".zip"
          className="text-sm"
          onChange={e => {
            const file = e.target.files?.[0];
            if (!file) return;
            void installPluginUpload(file)
              .then(p => {
                flash(t('customize.plugins.installed', { name: p.name }), 'ok');
                setAdding(null);
              })
              .catch((err: Error) => flash(err.message, 'error'));
          }}
        />
      </Sheet>
      <SourcesSheet
        open={adding === 'markets'}
        onClose={() => setAdding(null)}
        title={t('customize.plugins.markets')}
        hint={t('customize.plugins.marketsHint')}
        items={state.marketplaces.map(m => ({ id: m.id, label: m.location }))}
        onAdd={addMarketplace}
        onRemove={removeMarketplace}
        placeholder="owner/repo"
      />
    </>
  );
}

function MarketSection({
  market,
  installed,
  search,
  flash,
}: {
  market: Marketplace;
  installed: Plugin[];
  search: string;
  flash: ViewProps['flash'];
}) {
  const [data, setData] = useState<{ name: string; plugins: CatalogPlugin[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    listMarketplace(market).then(
      d => live && setData(d),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [market.location]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (data?.plugins ?? []).filter(p => matches(search, p.name, p.description, p.category, p.author));
  const isInstalled = (p: CatalogPlugin) =>
    installed.some(i => i.source.kind === 'marketplace' && i.source.label === `${data?.name}:${p.name}`);
  return (
    <section>
      <SectionHeader
        title={data?.name ?? market.name ?? market.location}
        count={data ? shown.length : undefined}
        onShowAll={shown.length > 8 ? () => setAll(a => !a) : undefined}
        showingAll={all}
      />
      {error ? <Notice tone="error">{error}</Notice> : null}
      {!data && !error ? <Loading text={t('customize.loading')} /> : null}
      {data ? (
        <Grid>
          {(all || search ? shown : shown.slice(0, 8)).map(p => (
            <ItemCard
              key={p.key}
              name={p.name}
              description={p.description}
              meta={[p.author ? t('customize.by', { name: p.author }) : '', p.category ?? '']
                .filter(Boolean)
                .join(' · ')}
              tile={<Tile name={p.name} />}
              action={
                isInstalled(p)
                  ? { kind: 'added' }
                  : p.location
                    ? {
                        kind: 'add',
                        busy: busy === p.key,
                        onAdd: () => {
                          setBusy(p.key);
                          void installPluginFromGitHub(p.location!, {
                            kind: 'marketplace',
                            url: repoUrl(p.location!),
                            label: `${data.name}:${p.name}`,
                          })
                            .then(x => flash(t('customize.plugins.installed', { name: x.name }), 'ok'))
                            .catch((e: Error) => flash(e.message, 'error'))
                            .finally(() => setBusy(null));
                        },
                      }
                    : { kind: 'none' }
              }
            />
          ))}
        </Grid>
      ) : null}
    </section>
  );
}

function PluginSheet({
  plugin: p,
  onClose,
  state,
}: {
  plugin: Plugin | null;
  onClose: () => void;
  state: typeof EMPTY_STATE;
}) {
  if (!p)
    return (
      <Sheet open={false} onClose={onClose} title="">
        {null}
      </Sheet>
    );
  const skills = state.skills.filter(s => p.skillIds.includes(s.id));
  const connectors = state.connectors.filter(c => p.connectorIds.includes(c.id));
  return (
    <Sheet open onClose={onClose} title={p.name} wide>
      <p className="text-[14px] text-nb-fg/80">{p.description}</p>
      <p className="text-[13px] text-nb-muted">
        {[
          p.version ? `v${p.version}` : '',
          p.author ? t('customize.by', { name: p.author }) : '',
          p.source.label ?? p.source.url ?? '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {skills.length ? (
        <div>
          <p className="mb-1 text-xs font-medium text-nb-muted">{t('customize.tab.skills')}</p>
          <ul className="flex flex-col gap-1 text-[14px]">
            {skills.map(s => (
              <li key={s.id}>
                <span className="font-medium">{s.name}</span> <span className="text-nb-muted">— {s.description}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {connectors.length ? (
        <div>
          <p className="mb-1 text-xs font-medium text-nb-muted">{t('customize.tab.connectors')}</p>
          <ul className="flex flex-col gap-1 text-[14px]">
            {connectors.map(c => (
              <li key={c.id}>
                <span className="font-medium">{c.name}</span>
                {c.enabled ? null : <span className="text-nb-muted"> — {t('customize.plugins.needsSetup')}</span>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {p.shortcutIds.length ? (
        <p className="text-[14px] text-nb-muted">
          {t('customize.plugins.shortcutsHint', { count: p.shortcutIds.length })}
        </p>
      ) : null}
      <div className="flex items-center gap-2 border-t border-nb-border pt-4">
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" checked={p.enabled} onChange={e => void setPluginEnabled(p.id, e.target.checked)} />
          {t('customize.enabled')}
        </label>
        <span className="flex-1" />
        <Button
          variant="danger"
          onClick={() => {
            if (!confirm(t('customize.plugins.confirmUninstall', { name: p.name }))) return;
            void uninstallPlugin(p.id).then(onClose);
          }}>
          <span className="flex items-center gap-1.5">
            <TrashIcon size={14} />
            {t('customize.plugins.uninstall')}
          </span>
        </Button>
      </div>
    </Sheet>
  );
}
