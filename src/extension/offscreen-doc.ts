// The one offscreen document an extension may have. Two features use it: saved files (blob URLs) and code mode (the
// sandboxed frame that runs the agent's programs). It is closed only when neither holds it.
const OFFSCREEN = 'offscreen.html';
const holders = new Map<string, number>();

/** Creates the offscreen document if it is not open. */
export async function ensureOffscreen(): Promise<void> {
  const url = chrome.runtime.getURL(OFFSCREEN);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [url],
  });
  if (contexts.length) return;
  await chrome.offscreen
    .createDocument({
      url: OFFSCREEN,
      reasons: [chrome.offscreen.Reason.BLOBS, chrome.offscreen.Reason.IFRAME_SCRIPTING],
      justification: 'Blob URLs for files the agent saves, and a sandboxed frame for the code the agent runs',
    })
    .catch(error => {
      // Two callers may race to create it: the second sees it exists.
      if (!/single offscreen|already/i.test(String(error))) throw error;
    });
}

/** Marks the document as in use by a feature. */
export function holdOffscreen(feature: string): void {
  holders.set(feature, (holders.get(feature) ?? 0) + 1);
}

/** Releases one use; the document closes when no feature holds it. */
export async function releaseOffscreen(feature: string): Promise<void> {
  const n = (holders.get(feature) ?? 0) - 1;
  if (n > 0) holders.set(feature, n);
  else holders.delete(feature);
  if (!holders.size) await chrome.offscreen.closeDocument().catch(() => undefined);
}
