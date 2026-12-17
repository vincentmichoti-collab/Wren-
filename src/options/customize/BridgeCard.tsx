// Settings → Customize → Connectors, at the top: whether Claude Code may use Wren's browser tools, what the last
// connection said, and the two commands that set it up. The switch is off until the user turns it on.
import { bridgeStorage } from '@src/bridge/store';
import { t } from '@src/ui/i18n';
import { useStorage } from '@src/ui/hooks';
import { SettingsCard } from '../SettingsCard';

const NONE = { enabled: false } as const;

/**
 * Turning the switch on asks Chrome for the native-messaging permission first (it is optional, so Wren installs without
 * it): without it Chrome cannot start the bridge host. Asked from the click itself, as Chrome requires.
 */
async function toggle(on: boolean): Promise<void> {
  if (on) {
    const granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false);
    if (!granted) {
      await bridgeStorage.set(s => ({
        ...s,
        enabled: false,
        error: 'Chrome did not give Wren the permission to talk to the bridge program.',
      }));
      return;
    }
  }
  await bridgeStorage.set(s => ({ ...s, enabled: on, error: undefined }));
}

export function BridgeCard() {
  const settings = useStorage(bridgeStorage, NONE);
  const extensionId = chrome.runtime.id;
  return (
    <SettingsCard title={t('bridge.title')} description={t('bridge.hint')} className="flex flex-col gap-4">
      <label className="flex items-center gap-3 text-[15px]">
        <input type="checkbox" checked={settings.enabled} onChange={e => void toggle(e.target.checked)} />
        {t('bridge.enable')}
      </label>
      {settings.enabled ? (
        <label className="flex items-start gap-3 text-[15px]">
          <input
            type="checkbox"
            className="mt-1"
            checked={settings.devUi === true}
            onChange={e => {
              const devUi = e.target.checked;
              void bridgeStorage.set(s => ({ ...s, devUi }));
            }}
          />
          <span>
            {t('bridge.devUi')}
            <span className="block text-[13px] text-nb-muted">{t('bridge.devUiHint')}</span>
          </span>
        </label>
      ) : null}
      {settings.error ? (
        <p className="text-[14px] text-red-700 dark:text-red-300">{t('bridge.failed', { error: settings.error })}</p>
      ) : null}
      <div className="flex flex-col gap-2 text-[14px]">
        <p className="text-nb-muted">{t('bridge.setup')}</p>
        <code className="block overflow-x-auto rounded-lg bg-nb-surface px-3 py-2 font-mono text-[13px]">
          node companion/install-bridge.mjs {extensionId}
        </code>
        <code className="block overflow-x-auto rounded-lg bg-nb-surface px-3 py-2 font-mono text-[13px]">
          claude mcp add wren -- node &quot;&lt;Wren folder&gt;/companion/wren-mcp.mjs&quot;
        </code>
      </div>
    </SettingsCard>
  );
}
