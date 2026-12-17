// Connectors: the MCP servers added (Yours), and Discover: a featured carousel, hand-picked servers and the public MCP
// Registry. Each connector opens a sheet with its status, sign-in, secrets and a choice per tool.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import { Button, Field, Input, Notice, Select } from '@src/ui/components';
import { ChevronLeftIcon, ChevronRightIcon, TrashIcon, VerifiedIcon } from '@src/ui/icons';
import { customizeStorage, getSecrets, patchConnector, setSecrets, statusStorage } from '@src/customize/store';
import { EMPTY_STATE } from '@src/customize/types';
import type { Connector, ConnectorStatus, ToolPolicy } from '@src/customize/types';
import { searchRegistry } from '@src/customize/discover';
import type { CatalogConnector } from '@src/customize/discover';
import { COLLECTIONS, FEATURED } from '@src/customize/featured';
import {
  addConnector,
  catalogDraft,
  deleteConnector,
  importConnectorsJson,
  localDraft,
  remoteDraft,
  setConnectorEnabled,
} from '@src/customize/actions';
import { closeConnector, isPooled, refreshConnector, signOut, NATIVE_HOST } from '@src/customize/mcp';
import {
  Empty,
  Grid,
  ItemCard,
  Loading,
  SectionHeader,
  Sheet,
  Tile,
  matches,
  parsePairs,
  splitArgs,
  textArea,
} from './parts';
import { sourceLine } from './SkillsView';
import { BridgeCard } from './BridgeCard';
import { GoogleCard } from './GoogleCard';
import type { ViewProps } from './types';

const STATUS_TONE: Record<ConnectorStatus['state'], string> = {
  connected: 'bg-emerald-500',
  connecting: 'bg-amber-400 motion-safe:animate-pulse',
  'needs-auth': 'bg-amber-500',
  error: 'bg-red-500',
  unreachable: 'bg-orange-500',
  off: 'bg-nb-border',
};

function statusText(s?: ConnectorStatus, enabled = true): string {
  if (!enabled) return t('customize.status.off');
  if (!s) return t('customize.status.unknown');
  return t(`customize.status.${s.state === 'needs-auth' ? 'needsAuth' : s.state}` as never);
}

function StatusDot({ status, enabled }: { status?: ConnectorStatus; enabled: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block size-2 shrink-0 rounded-full ${enabled && status ? STATUS_TONE[status.state] : 'bg-nb-border'}`}
    />
  );
}

/** How long a connect may go on elsewhere (the worker, another page) before its "connecting" counts as left behind. */
const CONNECTING_LEFT_MS = 60_000;

/**
 * A "connecting" state nothing here is working on and that is too old to be the worker's: the page that started it was
 * closed while its sign-in window was open. The card offers Connect again instead of a switch, so it never stays stuck.
 */
function leftConnecting(id: string, s?: ConnectorStatus): boolean {
  return s?.state === 'connecting' && !isPooled(id) && Date.now() - Date.parse(s.checkedAt) > CONNECTING_LEFT_MS;
}

function transportLabel(c: Connector): string {
  return c.config.transport === 'stdio' ? t('customize.connectors.local') : t('customize.connectors.remote');
}

export function ConnectorsView({ mode, search, filter, sort, adding, setAdding, flash }: ViewProps) {
  const state = useStorage(customizeStorage, EMPTY_STATE);
  const status = useStorage(statusStorage, {});
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, setPending] = useState<CatalogConnector | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const open = state.connectors.find(c => c.id === openId) ?? null;

  const yours = useMemo(() => {
    const list = state.connectors.filter(
      c =>
        matches(search, c.name, c.description) &&
        (filter === 'all' ||
          (filter === 'enabled' && c.enabled) ||
          (filter === 'disabled' && !c.enabled) ||
          (filter === 'remote' && c.config.transport !== 'stdio') ||
          (filter === 'local' && c.config.transport === 'stdio')),
    );
    return [...list].sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name) : b.installedAt.localeCompare(a.installedAt),
    );
  }, [state.connectors, search, filter, sort]);

  const installedKeys = new Set(
    state.connectors.map(c => (c.config.transport === 'stdio' ? c.config.args.join(' ') : c.config.url)),
  );
  const isAdded = (e: CatalogConnector) =>
    installedKeys.has(e.remote?.url ?? '') || (!!e.local && installedKeys.has(e.local.args.join(' ')));

  /** Says how a connection went: connected with its tools, or the error, with the connector's sheet opened. */
  const report = async (id: string, name: string) => {
    const s = (await statusStorage.get())[id];
    const c = (await customizeStorage.get()).connectors.find(x => x.id === id);
    if (s?.state === 'connected')
      flash(t('customize.connectors.connected', { name, count: c?.tools.length ?? 0 }), 'ok');
    else {
      flash(s?.error ?? t('customize.connectors.added', { name }), 'error');
      setOpenId(id);
    }
  };

  /**
   * One click: adds a catalogue entry and connects it at once, opening the service's sign-in window when it asks for
   * one. Only an entry that needs a key, or a local command to review, opens a form first.
   */
  const addEntry = async (e: CatalogConnector) => {
    const needs = e.remote ? e.remote.headers.filter(h => h.required) : (e.local?.env.filter(v => v.required) ?? []);
    // A local server runs a command on this computer: the form shows it before anything is added.
    if (needs.length || !e.remote) return setPending(e);
    const c = await addConnector(catalogDraft(e), 'interactive');
    await report(c.id, c.name);
  };

  /** One click on a card that needs sign-in or failed: drops the old connection and connects again, signing in when asked. */
  const connectNow = (c: Connector) => {
    setConnecting(c.id);
    void refreshConnector(c, true, { fresh: true })
      .catch(() => undefined)
      .then(() => report(c.id, c.name))
      .finally(() => setConnecting(null));
  };

  return (
    <>
      {mode !== 'discover' ? (
        <>
          {mode === 'both' ? <BridgeCard /> : null}
          {mode === 'both' ? <GoogleCard /> : null}
          {mode === 'both' ? (
            <SectionHeader title={t('customize.connectors.yoursHeading')} count={yours.length} />
          ) : null}
          {state.connectors.some(c => c.config.transport === 'stdio') ? <CompanionNotice /> : null}
          {yours.length ? (
            <Grid>
              {yours.map(c => (
                <ItemCard
                  key={c.id}
                  name={c.name}
                  description={
                    c.description ||
                    (c.config.transport === 'stdio' ? `${c.config.command} ${c.config.args.join(' ')}` : c.config.url)
                  }
                  meta={
                    <span className="flex items-center gap-1.5">
                      <StatusDot status={status[c.id]} enabled={c.enabled} />
                      {statusText(status[c.id], c.enabled)} · {transportLabel(c)}
                      {c.tools.length ? ` · ${t('customize.connectors.toolCount', { count: c.tools.length })}` : ''}
                    </span>
                  }
                  tile={<Tile name={c.name} />}
                  action={
                    c.enabled &&
                    (status[c.id]?.state === 'needs-auth' ||
                      status[c.id]?.state === 'error' ||
                      status[c.id]?.state === 'unreachable' ||
                      leftConnecting(c.id, status[c.id]))
                      ? {
                          kind: 'button',
                          label:
                            status[c.id]?.state === 'needs-auth'
                              ? t('customize.connectors.connect')
                              : t('customize.connectors.reconnect'),
                          busy: connecting === c.id,
                          onClick: () => connectNow(c),
                        }
                      : { kind: 'switch', checked: c.enabled, onChange: v => void setConnectorEnabled(c, v) }
                  }
                  onOpen={() => setOpenId(c.id)}
                />
              ))}
            </Grid>
          ) : (
            <Empty
              title={state.connectors.length ? t('customize.noMatch') : t('customize.connectors.emptyTitle')}
              body={t('customize.connectors.emptyBody')}
              action={
                <Button variant="primary" onClick={() => setAdding('remote')}>
                  {t('customize.connectors.addCustom')}
                </Button>
              }
            />
          )}
        </>
      ) : null}
      {mode !== 'yours' ? (
        <>
          {mode === 'both' ? <SectionHeader title={t('customize.connectors.addHeading')} count={undefined} /> : null}
          <DiscoverConnectors
            search={search}
            filter={filter}
            isAdded={isAdded}
            addEntry={addEntry}
            flash={flash}
            plain={mode === 'both'}
          />
        </>
      ) : null}

      <ConnectorSheet
        connector={open}
        status={open ? status[open.id] : undefined}
        onClose={() => setOpenId(null)}
        flash={flash}
        plugins={state.plugins}
      />
      <PendingSheet entry={pending} onClose={() => setPending(null)} flash={flash} onAdded={id => setOpenId(id)} />
      <RemoteSheet
        open={adding === 'remote'}
        onClose={() => setAdding(null)}
        flash={flash}
        onAdded={id => setOpenId(id)}
      />
      <LocalSheet
        open={adding === 'local'}
        onClose={() => setAdding(null)}
        flash={flash}
        onAdded={id => setOpenId(id)}
      />
      <Sheet open={adding === 'json'} onClose={() => setAdding(null)} title={t('customize.connectors.importJson')} wide>
        <JsonImport
          onDone={list => {
            flash(t('customize.connectors.added', { name: list.map(c => c.name).join(', ') }), 'ok');
            setAdding(null);
          }}
        />
      </Sheet>
    </>
  );
}

function Carousel({ onExplore }: { onExplore: (keys: string[]) => void }) {
  const [i, setI] = useState(0);
  const c = COLLECTIONS[i];
  const items = c.keys.map(k => FEATURED.find(f => f.name === k)).filter((f): f is CatalogConnector => !!f);
  const go = (d: number) => setI(x => (x + d + COLLECTIONS.length) % COLLECTIONS.length);
  return (
    <div className="mb-2">
      <div className="relative overflow-hidden rounded-2xl border border-nb-border bg-gradient-to-b from-nb-surface/40 to-[#c9643f]/15 px-16 py-8 text-center dark:to-[#d97757]/20">
        <p className="text-xs font-semibold uppercase tracking-wider text-nb-muted">
          {t('customize.connectors.featured')}
        </p>
        <p className="mt-1.5 font-serif text-[26px] leading-tight">{c.title}</p>
        <p className="mt-1 text-[14px] text-nb-fg/75">{c.subtitle}</p>
        <div className="mt-6 flex items-end justify-center gap-4">
          {items.map((f, n) => (
            <span key={f.key} className={n === 1 ? 'scale-110' : ''}>
              <Tile name={f.title} />
            </span>
          ))}
        </div>
        <Button className="mt-6 bg-nb-bg" onClick={() => onExplore(c.keys)}>
          {t('customize.explore')}
        </Button>
        <button
          type="button"
          aria-label={t('customize.previous')}
          onClick={() => go(-1)}
          className="absolute left-4 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-nb-bg/90 shadow-soft hover:bg-nb-bg">
          <ChevronLeftIcon size={18} />
        </button>
        <button
          type="button"
          aria-label={t('customize.next')}
          onClick={() => go(1)}
          className="absolute right-4 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-nb-bg/90 shadow-soft hover:bg-nb-bg">
          <ChevronRightIcon size={18} />
        </button>
      </div>
      <div className="mt-3 flex justify-center gap-1.5" aria-hidden>
        {COLLECTIONS.map((x, n) => (
          <span
            key={x.id}
            className={`h-1.5 rounded-full transition-all ${n === i ? 'w-6 bg-nb-fg' : 'w-1.5 bg-nb-border'}`}
          />
        ))}
      </div>
    </div>
  );
}

function DiscoverConnectors({
  search,
  filter,
  isAdded,
  addEntry,
  flash,
  plain = false,
}: {
  search: string;
  filter: ViewProps['filter'];
  isAdded: (e: CatalogConnector) => boolean;
  addEntry: (e: CatalogConnector) => Promise<void>;
  flash: ViewProps['flash'];
  /** The one-page Connectors view: no featured carousel, and the grid sits under its own heading. */
  plain?: boolean;
}) {
  const [focus, setFocus] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [registry, setRegistry] = useState<CatalogConnector[] | null>(null);
  const [next, setNext] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [debounced, setDebounced] = useState(search);
  const featuredRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search), 350);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    let live = true;
    setRegistry(null);
    setError(null);
    // The public registry is long and unsorted: it is searched, not listed.
    if (!debounced.trim()) return;
    searchRegistry(debounced).then(
      r => {
        if (!live) return;
        setRegistry(r.servers);
        setNext(r.next);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [debounced]);
  const kind = (e: CatalogConnector) =>
    filter === 'remote' ? !!e.remote : filter === 'local' ? !e.remote && !!e.local : true;
  const featured = FEATURED.filter(
    f => (!focus || focus.includes(f.name)) && matches(search, f.title, f.description) && kind(f),
  );
  // One-click first: remote servers that need no key (sign-in happens in the browser). Local commands and servers that
  // need a key wait under Advanced.
  const quick = featured.filter(f => !!f.remote && !f.remote.headers.some(h => h.required));
  const advanced = featured.filter(f => !quick.includes(f));
  const card = (e: CatalogConnector, verified = false) => (
    <ItemCard
      key={e.key}
      name={e.title}
      description={e.description}
      badges={verified ? <VerifiedIcon size={15} className="text-nb-muted" /> : null}
      meta={
        e.remote
          ? `${t('customize.connectors.remote')} · ${new URL(e.remote.url).hostname}`
          : `${t('customize.connectors.local')} · ${e.local?.args.join(' ')}`
      }
      tile={<Tile name={e.title} />}
      action={
        isAdded(e)
          ? { kind: 'added' }
          : {
              kind: 'add',
              busy: busy === e.key,
              onAdd: () => {
                setBusy(e.key);
                void addEntry(e)
                  .catch((err: Error) => flash(err.message, 'error'))
                  .finally(() => setBusy(null));
              },
            }
      }
    />
  );
  return (
    <>
      {!search && !plain ? (
        <Carousel
          onExplore={keys => {
            setFocus(keys);
            featuredRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
        />
      ) : null}
      <div ref={featuredRef}>
        {plain ? null : (
          <SectionHeader
            title={focus ? t('customize.connectors.collection') : t('customize.connectors.topConnectors')}
            count={featured.length}
            onShowAll={focus ? () => setFocus(null) : undefined}
            showingAll={false}
          />
        )}
        <Grid>{quick.map(f => card(f, true))}</Grid>
        {advanced.length ? (
          <details className="mt-4" open={!!search}>
            <summary className="cursor-pointer text-[14px] text-nb-muted">
              {t('customize.connectors.advanced', { count: advanced.length })}
            </summary>
            <div className="mt-3">
              <Grid>{advanced.map(f => card(f, true))}</Grid>
            </div>
          </details>
        ) : null}
      </div>
      <SectionHeader title={t('customize.connectors.registry')} count={registry?.filter(kind).length} />
      <p className="-mt-1 mb-3 text-[13px] text-nb-muted">
        {debounced.trim() ? t('customize.connectors.registryHint') : t('customize.connectors.registrySearch')}
      </p>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {debounced.trim() && !registry && !error ? <Loading text={t('customize.loading')} /> : null}
      {registry ? <Grid>{registry.filter(kind).map(e => card(e))}</Grid> : null}
      {registry && next ? (
        <div className="mt-4 flex justify-center">
          <Button
            onClick={() =>
              void searchRegistry(debounced, next).then(r => {
                setRegistry(list => [...(list ?? []), ...r.servers.filter(s => !list?.some(x => x.key === s.key))]);
                setNext(r.next);
              })
            }>
            {t('customize.loadMore')}
          </Button>
        </div>
      ) : null}
    </>
  );
}

const POLICY_LABEL: Record<ToolPolicy | 'default', () => string> = {
  default: () => t('customize.policy.default'),
  allow: () => t('customize.policy.allow'),
  ask: () => t('customize.policy.ask'),
  block: () => t('customize.policy.block'),
};

function ConnectorSheet({
  connector: c,
  status,
  onClose,
  flash,
  plugins,
}: {
  connector: Connector | null;
  status?: ConnectorStatus;
  onClose: () => void;
  flash: ViewProps['flash'];
  plugins: Array<{ id: string; name: string }>;
}) {
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [setKeys, setSetKeys] = useState<string[]>([]);
  useEffect(() => {
    setValues({});
    if (!c) return;
    void getSecrets(c.id).then(s =>
      setSetKeys(Object.keys({ ...s.headers, ...s.env }).filter(k => s.headers?.[k] ?? s.env?.[k])),
    );
  }, [c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c)
    return (
      <Sheet open={false} onClose={onClose} title="">
        {null}
      </Sheet>
    );
  const names = c.config.transport === 'stdio' ? (c.config.envNames ?? []) : (c.config.headerNames ?? []);
  const connect = () => {
    setBusy(true);
    // Reconnect drops the open connection first, so a stuck one is never reused.
    refreshConnector(c, true, { fresh: true })
      .then(tools => flash(t('customize.connectors.connected', { name: c.name, count: tools.length }), 'ok'))
      .catch((e: Error) => flash(e.message, 'error'))
      .finally(() => setBusy(false));
  };
  const saveValues = async () => {
    const field = c.config.transport === 'stdio' ? 'env' : 'headers';
    await setSecrets(c.id, s => ({
      ...s,
      [field]: { ...(s[field] ?? {}), ...Object.fromEntries(Object.entries(values).filter(([, v]) => v)) },
    }));
    await patchConnector(c.id, {});
    await closeConnector(c.id);
    setSetKeys(k => [...new Set([...k, ...Object.keys(values).filter(n => values[n])])]);
    setValues({});
    connect();
  };
  return (
    <Sheet open onClose={onClose} title={c.name} wide>
      <div className="flex flex-wrap items-center gap-2 text-[14px]">
        <StatusDot status={status} enabled={c.enabled} />
        <span>{statusText(status, c.enabled)}</span>
        <span className="text-nb-muted">· {sourceLine(c.source, plugins)}</span>
      </div>
      {status?.error && c.enabled ? (
        <Notice tone={status.state === 'needs-auth' ? 'warn' : 'error'}>{status.error}</Notice>
      ) : null}
      <p className="break-all rounded-lg bg-nb-surface/60 px-3 py-2 font-mono text-[12.5px]">
        {c.config.transport === 'stdio'
          ? `${c.config.command} ${c.config.args.join(' ')}`
          : `${c.config.transport.toUpperCase()} · ${c.config.url}`}
      </p>
      {c.config.transport === 'stdio' ? <CompanionNotice /> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || !c.enabled} onClick={connect}>
          {busy
            ? t('customize.connectors.connecting')
            : status?.state && status.state !== 'needs-auth' && status.state !== 'off'
              ? t('customize.connectors.reconnect')
              : t('customize.connectors.connect')}
        </Button>
        {c.config.transport !== 'stdio' ? (
          <Button
            disabled={busy}
            onClick={() => void signOut(c.id).then(() => flash(t('customize.connectors.signedOut'), 'info'))}>
            {t('customize.connectors.signOut')}
          </Button>
        ) : null}
      </div>
      {names.length ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-nb-muted">
            {c.config.transport === 'stdio'
              ? t('customize.connectors.envTitle')
              : t('customize.connectors.headersTitle')}
          </p>
          {names.map(n => (
            <Field key={n} label={n}>
              <Input
                type="password"
                autoComplete="off"
                value={values[n] ?? ''}
                placeholder={
                  setKeys.includes(n) ? t('customize.connectors.valueSet') : t('customize.connectors.valueMissing')
                }
                onChange={e => setValues(v => ({ ...v, [n]: e.target.value }))}
              />
            </Field>
          ))}
          <div>
            <Button disabled={!Object.values(values).some(Boolean)} onClick={() => void saveValues()}>
              {t('customize.saveAndConnect')}
            </Button>
          </div>
        </div>
      ) : null}
      {/* Per-tool permissions are for people who want to change the defaults: closed until opened. */}
      <details className="group">
        <summary className="mb-2 cursor-pointer text-xs font-medium text-nb-muted">
          {t('customize.connectors.toolsTitle', { count: c.tools.length })}
        </summary>
        {c.tools.length ? (
          <ul className="flex max-h-80 flex-col divide-y divide-nb-border overflow-y-auto rounded-xl border border-nb-border">
            {c.tools.map(tool => (
              <li key={tool.name} className="flex items-start gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-[14px] font-medium">
                    <span className="truncate">{tool.title ?? tool.name}</span>
                    {tool.readOnly ? (
                      <span className="rounded bg-nb-surface px-1 text-[11px] font-normal text-nb-muted">
                        {t('customize.connectors.readOnly')}
                      </span>
                    ) : null}
                    {tool.destructive ? (
                      <span className="rounded bg-red-500/10 px-1 text-[11px] font-normal text-red-700 dark:text-red-300">
                        {t('customize.connectors.destructive')}
                      </span>
                    ) : null}
                  </p>
                  <p className="line-clamp-2 text-[12.5px] text-nb-muted">{tool.description}</p>
                </div>
                <Select
                  aria-label={t('customize.connectors.policyFor', { tool: tool.name })}
                  className="w-40 shrink-0 text-[13px]"
                  value={c.toolPolicies[tool.name] ?? 'default'}
                  onChange={e => {
                    const v = e.target.value as ToolPolicy | 'default';
                    const next = { ...c.toolPolicies };
                    if (v === 'default') delete next[tool.name];
                    else next[tool.name] = v;
                    void patchConnector(c.id, { toolPolicies: next });
                  }}>
                  {(['default', 'allow', 'ask', 'block'] as const).map(p => (
                    <option key={p} value={p}>
                      {POLICY_LABEL[p]()}
                    </option>
                  ))}
                </Select>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-nb-muted">{t('customize.connectors.noTools')}</p>
        )}
      </details>
      <div className="flex items-center gap-2 border-t border-nb-border pt-4">
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" checked={c.enabled} onChange={e => void setConnectorEnabled(c, e.target.checked)} />
          {t('customize.enabled')}
        </label>
        <span className="flex-1" />
        <Button
          variant="danger"
          onClick={() => {
            if (!confirm(t('customize.confirmRemove', { name: c.name }))) return;
            void deleteConnector(c.id).then(onClose);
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

/** A catalogue entry that needs keys before it can connect. */
function PendingSheet({
  entry,
  onClose,
  flash,
  onAdded,
}: {
  entry: CatalogConnector | null;
  onClose: () => void;
  flash: ViewProps['flash'];
  onAdded: (id: string) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setValues({}), [entry?.key]);
  if (!entry)
    return (
      <Sheet open={false} onClose={onClose} title="">
        {null}
      </Sheet>
    );
  const fields = entry.remote ? entry.remote.headers : (entry.local?.env ?? []);
  const ready = fields.filter(f => f.required).every(f => values[f.name]?.trim());
  return (
    <Sheet open onClose={onClose} title={entry.title}>
      <p className="text-[14px] text-nb-muted">{entry.description}</p>
      {entry.local && !entry.remote ? (
        <p className="break-all rounded-lg bg-nb-surface/60 px-3 py-2 font-mono text-[12.5px]">
          {entry.local.command} {entry.local.args.join(' ')}
        </p>
      ) : null}
      {entry.local && !entry.remote ? <CompanionNotice /> : null}
      {fields.map(f => (
        <Field key={f.name} label={`${f.name}${f.required ? ' *' : ''}`} hint={f.description}>
          <Input
            type={f.secret ? 'password' : 'text'}
            autoComplete="off"
            value={values[f.name] ?? ''}
            onChange={e => setValues(v => ({ ...v, [f.name]: e.target.value }))}
          />
        </Field>
      ))}
      <div>
        <Button
          variant="primary"
          disabled={!ready || busy}
          onClick={() => {
            setBusy(true);
            addConnector(catalogDraft(entry, values), 'interactive')
              .then(c => {
                flash(t('customize.connectors.added', { name: c.name }), 'ok');
                onClose();
                onAdded(c.id);
              })
              .catch((e: Error) => flash(e.message, 'error'))
              .finally(() => setBusy(false));
          }}>
          {t('customize.addAndConnect')}
        </Button>
      </div>
    </Sheet>
  );
}

/** The host of a web address as typed, for a name and a placeholder; empty when it is not a web address yet. */
function hostOf(url: string): string {
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return '';
  }
}

function RemoteSheet({
  open,
  onClose,
  flash,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  flash: ViewProps['flash'];
  onAdded: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState<'http' | 'sse'>('http');
  const [headers, setHeaders] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open={open} onClose={onClose} title={t('customize.connectors.addCustom')}>
      <p className="text-[14px] text-nb-muted">{t('customize.connectors.customHint')}</p>
      <Field label={t('customize.connectors.url')}>
        <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com/mcp" />
      </Field>
      {/* Name, transport and headers are for the few servers that need them; most connect from the URL alone. */}
      <details className="rounded-lg border border-nb-border px-3 py-2 text-[14px]">
        <summary className="cursor-pointer text-nb-muted">{t('customize.connectors.advanced')}</summary>
        <div className="mt-3 flex flex-col gap-4">
          <Field label={t('customize.field.name')}>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder={hostOf(url)} />
          </Field>
          <Field label={t('customize.connectors.transport')}>
            <Select value={transport} onChange={e => setTransport(e.target.value as 'http' | 'sse')}>
              <option value="http">Streamable HTTP</option>
              <option value="sse">SSE</option>
            </Select>
          </Field>
          <Field label={t('customize.connectors.headers')} hint={t('customize.connectors.headersHint')}>
            <textarea
              className={`${textArea} min-h-20`}
              value={headers}
              onChange={e => setHeaders(e.target.value)}
              placeholder="Authorization: Bearer …"
            />
          </Field>
        </div>
      </details>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div>
        <Button
          variant="primary"
          disabled={!/^https?:\/\//.test(url.trim()) || busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            Promise.resolve()
              .then(() =>
                addConnector(
                  remoteDraft({ name: name.trim() || hostOf(url), url, transport, headers: parsePairs(headers) }),
                  'interactive',
                ),
              )
              .then(c => {
                flash(t('customize.connectors.added', { name: c.name }), 'ok');
                setName('');
                setUrl('');
                setHeaders('');
                onClose();
                onAdded(c.id);
              })
              .catch((e: Error) => setError(e.message))
              .finally(() => setBusy(false));
          }}>
          {t('customize.addAndConnect')}
        </Button>
      </div>
    </Sheet>
  );
}

function LocalSheet({
  open,
  onClose,
  flash,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  flash: ViewProps['flash'];
  onAdded: (id: string) => void;
}) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [env, setEnv] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet open={open} onClose={onClose} title={t('customize.connectors.addLocal')}>
      <CompanionNotice />
      <Field label={t('customize.field.name')}>
        <Input value={name} onChange={e => setName(e.target.value)} placeholder="Filesystem" />
      </Field>
      <Field label={t('customize.connectors.command')} hint={t('customize.connectors.commandHint')}>
        <Input
          value={command}
          onChange={e => setCommand(e.target.value)}
          placeholder="npx -y @modelcontextprotocol/server-filesystem C:\Users\me\Documents"
        />
      </Field>
      <Field label={t('customize.connectors.env')} hint={t('customize.connectors.envHint')}>
        <textarea
          className={`${textArea} min-h-20`}
          value={env}
          onChange={e => setEnv(e.target.value)}
          placeholder="API_KEY=…"
        />
      </Field>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div>
        <Button
          variant="primary"
          disabled={!command.trim()}
          onClick={() => {
            const [cmd, ...args] = splitArgs(command);
            setError(null);
            addConnector(localDraft({ name, command: cmd, args, env: parsePairs(env, '=') }), 'interactive')
              .then(c => {
                flash(t('customize.connectors.added', { name: c.name }), 'ok');
                setName('');
                setCommand('');
                setEnv('');
                onClose();
                onAdded(c.id);
              })
              .catch((e: Error) => setError(e.message));
          }}>
          {t('customize.addAndConnect')}
        </Button>
      </div>
    </Sheet>
  );
}

function JsonImport({ onDone }: { onDone: (list: Connector[]) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <p className="text-[14px] text-nb-muted">{t('customize.connectors.importHint')}</p>
      <textarea
        className={`${textArea} min-h-48`}
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder={
          '{\n  "mcpServers": {\n    "deepwiki": { "type": "http", "url": "https://mcp.deepwiki.com/mcp" }\n  }\n}'
        }
      />
      {error ? <Notice tone="error">{error}</Notice> : null}
      <div>
        <Button
          variant="primary"
          disabled={!text.trim()}
          onClick={() =>
            void importConnectorsJson(text)
              .then(list => {
                setText('');
                onDone(list);
              })
              .catch((e: Error) => setError(e.message))
          }>
          {t('customize.import')}
        </Button>
      </div>
    </>
  );
}

/** Local connectors run through the companion app: how to install it, and Chrome's permission to talk to it. */
export function CompanionNotice() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    void chrome.permissions.contains({ permissions: ['nativeMessaging'] }).then(setAllowed, () => setAllowed(false));
  }, []);
  return (
    <Notice tone="info">
      <p className="font-medium">{t('customize.companion.title')}</p>
      <p className="mt-1">{t('customize.companion.body')}</p>
      <pre className="mt-2 overflow-x-auto rounded-md bg-nb-bg px-2 py-1.5 font-mono text-[12px]">
        {`node companion/install.mjs ${chrome.runtime.id}`}
      </pre>
      <p className="mt-1 text-xs text-nb-muted">{t('customize.companion.host', { host: NATIVE_HOST })}</p>
      {allowed === false ? (
        <Button
          className="mt-2"
          onClick={() => void chrome.permissions.request({ permissions: ['nativeMessaging'] }).then(setAllowed)}>
          {t('customize.companion.allow')}
        </Button>
      ) : null}
    </Notice>
  );
}
