// The page Chrome opens after the extension is removed.
// Wren sets none until it has a survey of its own (src/ui/brand.ts); an empty address clears it.
import { BRAND } from '@src/ui/brand';

export const UNINSTALL_FORM: string = BRAND.uninstallSurvey;

/** Sets the page at worker start. */
export function setUninstallPage(): void {
  void chrome.runtime.setUninstallURL(UNINSTALL_FORM).catch(error => console.error('[uninstall] page not set', error));
}
