import { createRoot } from 'react-dom/client';
import '@src/ui/index.css';
import { watchSystemTheme } from '@src/ui/theme';
import { installTestHook } from '@src/side-panel/test-hook';
import { App } from './App';
import { installConnectorFixtures } from './test-connectors';

const container = document.querySelector('#app-container');
if (!container) throw new Error('Cannot find #app-container');
watchSystemTheme();
installTestHook(0, 'options');
const render = () => createRoot(container).render(<App />);
// Autorun builds may add the connector sign-in fixtures first; other builds render at once.
if (import.meta.env.WXT_AUTORUN_URL) void installConnectorFixtures().finally(render);
else render();
