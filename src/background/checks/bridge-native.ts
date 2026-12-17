// What Chrome says when the extension opens the bridge host: shows whether Chrome finds the registered manifest.
import { defineCheck } from './registry';

defineCheck({
  name: 'bridge-native',
  title: 'Chrome finds the bridge host',
  description: 'Opens a native port to com.wren.bridge and reports what Chrome answered.',
  async run() {
    const said = await new Promise<string>(resolve => {
      const port = chrome.runtime.connectNative('com.wren.bridge');
      port.onDisconnect.addListener(() => resolve(`disconnected: ${chrome.runtime.lastError?.message ?? 'no error'}`));
      port.onMessage.addListener(m => resolve(`message: ${JSON.stringify(m)}`));
      setTimeout(() => resolve('still connected after 3 s'), 3000);
    });
    return { said, id: chrome.runtime.id };
  },
});
