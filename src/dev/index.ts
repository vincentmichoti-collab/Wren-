// Developer build only (`pnpm build:dev`, autorun builds): the layer's test extension (checks, scenarios, the test
// panel's messages) and the bridge that lets Claude Code drive Wren. The store build imports src/dev/none.ts instead, so
// none of this ships to users or loads at the product worker's start.
import '@src/background/index';
import { watchBridge } from '@src/bridge';
import { installLogRing } from '@src/bridge/dev';
import { bridgeDev } from '@src/extension/bridge-dev';
import { runManager } from '@src/extension/index';

// The worker's warnings and errors are kept in memory for the bridge's wren_logs; the console still prints them.
installLogRing();
// Claude Code access: starts the bridge host only when the user has turned it on (Settings → Customize → Connectors).
watchBridge({ call: (name, args) => runManager.bridgeCall(name, args), dev: bridgeDev(runManager) });
// Developer build only: the same developer tools on the worker's global, for a test browser driven by Playwright.
(globalThis as unknown as { __wrenDev: ReturnType<typeof bridgeDev> }).__wrenDev = bridgeDev(runManager);
