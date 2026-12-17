// The bridge's settings, kept in the browser: whether Claude Code may use Wren's tools, the conversation the bridge's
// calls run in, and the last connection result (so Settings can say what went wrong).
import { createStorage } from '@src/store/storage';

export interface BridgeSettings {
  enabled: boolean;
  /** The conversation the bridge's calls run in; made the first time it is needed. */
  conversationId?: string;
  /** The last connection outcome: the host's name is not registered, or the error Chrome gave. */
  error?: string;
  /**
   * Developer access: Claude Code may also open and drive Wren's own side panel and Settings through the bridge, and
   * read their errors, to test Wren in the user's own Chrome. Off until the user turns it on. Approval cards and the
   * switch to Auto mode stay the user's even then.
   */
  devUi?: boolean;
}

export const bridgeStorage = createStorage<BridgeSettings>('nb.bridge', { enabled: false }, { liveUpdate: true });

/** The host's name, as the installer registers it. */
export const BRIDGE_HOST = 'com.wren.bridge';
