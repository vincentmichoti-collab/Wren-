#!/usr/bin/env node
// Installs the companion app (connector-host.mjs) as a Chrome native-messaging host for Nanobrowser's local connectors.
//
//   node companion/install.mjs <extension-id> [another-extension-id ...]
//   node companion/install.mjs --uninstall
//
// It writes the host manifest, allowing only the given extension IDs, and registers it for Chrome, Edge, Brave and
// Chromium: in the registry (HKCU) on Windows, in the browsers' NativeMessagingHosts folders on macOS and Linux.
// Then restart the browser. Nothing runs until the extension connects; the host listens on no port.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'com.nanobrowser.connectors';
const here = path.dirname(fileURLToPath(import.meta.url));
const hostScript = path.join(here, 'connector-host.mjs');
const args = process.argv.slice(2);
const uninstall = args.includes('--uninstall');
const ids = args.filter(a => /^[a-p]{32}$/.test(a));

if (!uninstall && !ids.length) {
  console.error('Usage: node companion/install.mjs <extension-id> [more ids]   (the ID is on chrome://extensions)');
  process.exit(1);
}

const home = os.homedir();
const platform = process.platform;
const dataDir =
  platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Nanobrowser')
    : path.join(home, '.config', 'nanobrowser');
const manifestPath = path.join(dataDir, `${NAME}.json`);

const browsers =
  platform === 'darwin'
    ? ['Google/Chrome', 'Microsoft Edge', 'BraveSoftware/Brave-Browser', 'Chromium'].map(b =>
        path.join(home, 'Library', 'Application Support', b, 'NativeMessagingHosts'),
      )
    : ['google-chrome', 'microsoft-edge', 'BraveSoftware/Brave-Browser', 'chromium'].map(b =>
        path.join(home, '.config', b, 'NativeMessagingHosts'),
      );

const registry = [
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts',
  'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts',
  'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts',
  'HKCU\\Software\\Chromium\\NativeMessagingHosts',
].map(k => `${k}\\${NAME}`);

if (uninstall) {
  if (platform === 'win32') {
    for (const key of registry) {
      try {
        execFileSync('reg', ['delete', key, '/f'], { stdio: 'ignore' });
      } catch {
        // Not registered for that browser.
      }
    }
  } else {
    for (const dir of browsers) fs.rmSync(path.join(dir, `${NAME}.json`), { force: true });
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log('The companion app is uninstalled.');
  process.exit(0);
}

fs.mkdirSync(dataDir, { recursive: true });

// Chrome starts the host as an executable: a .cmd wrapper on Windows, a shell script elsewhere, each calling this
// Node with the host script, so the host runs with the Node that installed it.
let launcher;
if (platform === 'win32') {
  launcher = path.join(dataDir, 'connector-host.cmd');
  fs.writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${hostScript}" %*\r\n`);
} else {
  launcher = path.join(dataDir, 'connector-host.sh');
  fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${hostScript}" "$@"\n`);
  fs.chmodSync(launcher, 0o755);
}

const manifest = {
  name: NAME,
  description: 'Nanobrowser companion app: runs local MCP servers for local connectors',
  path: launcher,
  type: 'stdio',
  allowed_origins: ids.map(id => `chrome-extension://${id}/`),
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

if (platform === 'win32') {
  for (const key of registry)
    execFileSync('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { stdio: 'ignore' });
} else {
  for (const dir of browsers) {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(manifestPath, path.join(dir, `${NAME}.json`));
  }
}

console.log(`Installed ${NAME} for ${ids.length} extension ID(s).`);
console.log(`Manifest: ${manifestPath}`);
console.log('Restart the browser, then allow the companion app in Settings → Customize → Connectors.');
