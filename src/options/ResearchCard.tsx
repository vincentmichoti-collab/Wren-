// Settings → Providers → Research: the web search provider and its key (Exa, Parallel or Perplexity, brought by the
// user), and the fast model for overhead work: answering read_url's questions from a page and writing research
// summaries. The search key is stored like a model provider's key: never exported, sent only to its provider.
import { useState } from 'react';
import { DEFAULT_SETTINGS, keysStorage, LOCAL_KINDS, providersStorage, settingsStorage } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';
import { DEFAULT_SEARCH, searchKeysStorage, searchSettingsStorage } from '@src/store/search';
import { SEARCH_PROVIDER_INFO, SEARCH_PROVIDERS } from '@src/web/search';
import type { SearchProviderId } from '@src/web/search';
import { Button, Input, Select } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { t } from '@src/ui/i18n';
import { SettingsCard, SettingsRow } from './SettingsCard';

const EMPTY_PROVIDERS: ProviderConfig[] = [];
const EMPTY_KEYS: Record<string, string> = {};
const EMPTY_SEARCH_KEYS: Partial<Record<SearchProviderId, string>> = {};

export function ResearchCard() {
  const settings = useStorage(settingsStorage, DEFAULT_SETTINGS);
  const providers = useStorage(providersStorage, EMPTY_PROVIDERS);
  const keys = useStorage(keysStorage, EMPTY_KEYS);
  const search = useStorage(searchSettingsStorage, DEFAULT_SEARCH);
  const searchKeys = useStorage(searchKeysStorage, EMPTY_SEARCH_KEYS);
  const [draft, setDraft] = useState('');

  const provider = search.provider ?? 'exa';
  const saved = !!searchKeys[provider]?.trim();
  const info = SEARCH_PROVIDER_INFO[provider];

  // Every model with a key, or on a local server, can be the fast model.
  const choices = providers
    .filter(p => LOCAL_KINDS.has(p.kind) || keys[p.id]?.trim())
    .flatMap(p => p.models.map(m => ({ value: `${p.id}\u0000${m.name}`, label: `${p.name} · ${m.name}` })));
  const chosen = settings.fastModel ? `${settings.fastModel.providerId}\u0000${settings.fastModel.model}` : '';
  const current = choices.some(c => c.value === chosen) ? chosen : '';
  const chosenLocator = settings.locatorModel
    ? `${settings.locatorModel.providerId}\u0000${settings.locatorModel.model}`
    : '';
  const currentLocator = choices.some(c => c.value === chosenLocator) ? chosenLocator : '';

  const saveKey = () => {
    const key = draft.trim();
    if (!key) return;
    void searchKeysStorage.set(k => ({ ...k, [provider]: key }));
    void searchSettingsStorage.set(s => ({ ...s, provider }));
    setDraft('');
  };

  return (
    <SettingsCard title={t('research.title')} description={t('research.description')} className="flex flex-col gap-6">
      <SettingsRow label={t('research.provider')} description={t('research.providerHint')}>
        <Select
          aria-label={t('research.provider')}
          className="sm:max-w-xs"
          value={provider}
          onChange={e => {
            const next = e.target.value as SearchProviderId;
            setDraft('');
            void searchSettingsStorage.set(s => ({ ...s, provider: next }));
          }}>
          {SEARCH_PROVIDERS.map(id => (
            <option key={id} value={id}>
              {SEARCH_PROVIDER_INFO[id].label}
            </option>
          ))}
        </Select>
      </SettingsRow>
      <SettingsRow
        label={t('research.key', { provider: info.label })}
        description={saved ? t('research.keySaved') : t('research.keyHint', { url: info.keyUrl })}>
        <div className="flex items-center gap-2">
          <Input
            aria-label={t('research.key', { provider: info.label })}
            type="password"
            autoComplete="off"
            className="w-full sm:max-w-sm"
            placeholder={saved ? '•'.repeat(16) : ''}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') saveKey();
            }}
          />
          <Button disabled={!draft.trim()} onClick={saveKey}>
            {t('common.save')}
          </Button>
          {saved ? (
            <Button onClick={() => void searchKeysStorage.set(({ [provider]: _removed, ...rest }) => rest)}>
              {t('common.remove')}
            </Button>
          ) : null}
        </div>
      </SettingsRow>
      <SettingsRow label={t('research.fastModel')} description={t('research.fastModelHint')}>
        <Select
          aria-label={t('research.fastModel')}
          className="sm:max-w-xs"
          value={current}
          onChange={e => {
            const [providerId, model] = e.target.value.split('\u0000');
            void settingsStorage.set(s => ({ ...s, fastModel: providerId ? { providerId, model } : null }));
          }}>
          <option value="">{t('models.none')}</option>
          {choices.map(c => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
      </SettingsRow>
      <SettingsRow label={t('research.locator')} description={t('research.locatorHint')}>
        <Select
          aria-label={t('research.locator')}
          className="sm:max-w-xs"
          value={currentLocator}
          onChange={e => {
            const [providerId, model] = e.target.value.split('\u0000');
            void settingsStorage.set(s => ({ ...s, locatorModel: providerId ? { providerId, model } : null }));
          }}>
          <option value="">{t('models.none')}</option>
          {choices.map(c => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
      </SettingsRow>
    </SettingsCard>
  );
}
