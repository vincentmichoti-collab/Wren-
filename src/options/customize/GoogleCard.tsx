// Settings → Customize → Connectors: Google Workspace, built in. One "Sign in with Google" button through Chrome's
// OAuth window, which also turns the connector on. With Wren's built-in client ID that is all a user sees; the user's
// own client ID and its setup steps are under Advanced. The token never reaches this page.
import { useState } from 'react';
import { BRAND } from '@src/ui/brand';
import { clientIdProblem, googleRedirectUrl, googleStorage, serviceOn, signInGoogle, signOutGoogle } from '@src/google';
import type { GoogleService, GoogleSettings } from '@src/google';
import { t } from '@src/ui/i18n';
import { useStorage } from '@src/ui/hooks';
import { SettingsCard } from '../SettingsCard';

const DEFAULTS: GoogleSettings = {
  enabled: false,
  services: { gmail: true, sheets: true, docs: true, drive: true, calendar: true },
};
const SERVICES: GoogleService[] = ['gmail', 'sheets', 'docs', 'drive', 'calendar'];

export function GoogleCard() {
  const settings = useStorage(googleStorage, DEFAULTS);
  const [clientId, setClientId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shownId = clientId ?? settings.clientId ?? '';
  const redirect = googleRedirectUrl();
  const [copied, setCopied] = useState(false);
  const problem = clientIdProblem(shownId);
  const ready = !problem && (!!shownId.trim() || !!BRAND.googleClientId);

  const save = () =>
    void googleStorage
      .set(s => ({ ...s, clientId: shownId.trim() || undefined, error: undefined }))
      .then(() => setClientId(null));

  const signIn = async () => {
    setBusy(true);
    try {
      if (clientId !== null) await googleStorage.set(s => ({ ...s, clientId: shownId.trim() || undefined }));
      setClientId(null);
      // Signing in is turning it on: one click, as in Claude's connectors.
      await googleStorage.set(s => ({ ...s, enabled: true }));
      await signInGoogle();
    } catch {
      // The error is kept in the settings and shown below.
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsCard title={t('google.title')} description={t('google.hint')} className="flex flex-col gap-4">
      <label className="flex items-center gap-3 text-[15px]">
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={e => {
            const enabled = e.target.checked;
            void googleStorage.set(s => ({ ...s, enabled }));
          }}
        />
        {t('google.enable')}
      </label>
      <fieldset className="flex flex-wrap items-center gap-4 text-[14px]">
        <legend className="mb-1 text-nb-muted">{t('google.services')}</legend>
        {SERVICES.map(service => (
          <label key={service} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={serviceOn(settings, service)}
              onChange={e => {
                const on = e.target.checked;
                void googleStorage.set(s => ({ ...s, services: { ...s.services, [service]: on } }));
              }}
            />
            {t(`google.service.${service}`)}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 text-[14px]">
        <span>{settings.account ? t('google.signedIn', { account: settings.account }) : t('google.notSignedIn')}</span>
        <button
          type="button"
          disabled={busy || !ready}
          className="rounded-lg bg-nb-accent px-3 py-1.5 text-white disabled:opacity-50"
          onClick={() => void signIn()}>
          {t('google.signIn')}
        </button>
        {settings.account ? (
          <button
            type="button"
            className="rounded-lg border border-nb-border px-3 py-1.5"
            onClick={() => void signOutGoogle()}>
            {t('google.signOut')}
          </button>
        ) : null}
      </div>
      {settings.error ? (
        <p className="text-[14px] text-red-700 dark:text-red-300">{t('google.failed', { error: settings.error })}</p>
      ) : null}
      <details className="text-[14px]" open={!BRAND.googleClientId && !settings.account}>
        <summary className="cursor-pointer text-nb-muted">{t('google.advanced')}</summary>
        <div className="mt-3 flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-[14px]">
            {t('google.clientId')}
            <span className="flex gap-2">
              <input
                className="min-w-0 flex-1 rounded-lg border border-nb-border bg-transparent px-3 py-1.5 font-mono text-[13px]"
                value={shownId}
                placeholder="1234567890-abc.apps.googleusercontent.com"
                spellCheck={false}
                onChange={e => setClientId(e.target.value)}
              />
              <button type="button" className="rounded-lg border border-nb-border px-3 py-1.5" onClick={save}>
                {t('google.save')}
              </button>
            </span>
            {problem ? (
              <span className="text-red-700 dark:text-red-300">
                {t(problem === 'redirect' ? 'google.notRedirect' : 'google.badId')}
              </span>
            ) : null}
          </label>
          <div className="flex flex-col gap-2 text-[14px] text-nb-muted">
            <p>{t('google.setup')}</p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>{t('google.step1')}</li>
              <li>{t('google.step2')}</li>
              <li>
                {t('google.step3')}
                <span className="mt-1 flex items-center gap-2">
                  <code className="block flex-1 overflow-x-auto rounded-lg bg-nb-surface px-3 py-2 font-mono text-[13px] text-nb-fg">
                    {redirect}
                  </code>
                  <button
                    type="button"
                    className="rounded-lg border border-nb-border px-3 py-1.5 text-nb-fg"
                    onClick={() => void navigator.clipboard.writeText(redirect).then(() => setCopied(true))}>
                    {copied ? t('google.copied') : t('google.copy')}
                  </button>
                </span>
              </li>
              <li>{t('google.step4')}</li>
            </ol>
            <p>{t('google.mismatch')}</p>
          </div>
        </div>
      </details>
    </SettingsCard>
  );
}
