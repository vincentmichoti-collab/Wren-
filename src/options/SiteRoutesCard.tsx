// Settings → Data → Learned sites: what read_url learned about each site (read without a tab, or needs the browser and
// why), most recent first. The user can make a site always use the browser, or forget what was learned.
import { Button } from '@src/ui/components';
import { t } from '@src/ui/i18n';
import { useStorage } from '@src/ui/hooks';
import { forget, pinToTab, siteRoutesStorage } from '@src/store/sites';
import type { SiteRoutes } from '@src/store/sites';
import { SettingsCard } from './SettingsCard';

const NONE: SiteRoutes = {};
/** Rows shown before "Show all". */
const SHOWN = 30;

export function SiteRoutesCard() {
  const routes = useStorage(siteRoutesStorage, NONE);
  const sites = Object.keys(routes).sort((a, b) => routes[b].at - routes[a].at);
  return (
    <SettingsCard title={t('sites.title')} description={t('sites.hint')} className="flex flex-col gap-3">
      {sites.length ? (
        <>
          <ul className="flex flex-col divide-y divide-nb-border/70" aria-label={t('sites.title')}>
            {sites.slice(0, SHOWN).map(site => {
              const r = routes[site];
              const tab = r.route === 'tab';
              return (
                <li key={site} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-mono text-[13px]">{site}</span>
                    <span className="text-xs text-nb-muted">
                      {tab ? `${t('sites.tab')} · ${r.detail}` : t('sites.fetch')} ·{' '}
                      {t(r.hits === 1 ? 'sites.readsOne' : 'sites.reads', { count: r.hits })}
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs ${
                      tab ? 'bg-nb-surface text-nb-fg' : 'bg-nb-accent/15 text-nb-accent-strong'
                    }`}>
                    {tab ? t('sites.tabShort') : t('sites.fetchShort')}
                  </span>
                  {!r.pinned ? (
                    <Button
                      variant="ghost"
                      onClick={() => void siteRoutesStorage.set(prev => pinToTab(prev, site, Date.now()))}>
                      {t('sites.pin')}
                    </Button>
                  ) : null}
                  <Button variant="ghost" onClick={() => void siteRoutesStorage.set(prev => forget(prev, site))}>
                    {t('sites.forget')}
                  </Button>
                </li>
              );
            })}
          </ul>
          {sites.length > SHOWN ? (
            <p className="text-xs text-nb-muted">{t('sites.more', { count: sites.length - SHOWN })}</p>
          ) : null}
          <Button className="self-start" onClick={() => void siteRoutesStorage.set({})}>
            {t('sites.forgetAll')}
          </Button>
        </>
      ) : (
        <p className="text-sm text-nb-muted">{t('sites.empty')}</p>
      )}
    </SettingsCard>
  );
}
