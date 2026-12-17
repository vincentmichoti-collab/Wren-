#!/usr/bin/env node
// Installs Wren's bridge host (bridge-host.mjs) for Chrome, Edge, Brave and Chromium, so Wren can offer its browser tools
// to Claude Code. Run it once, with Wren's extension ID (chrome://extensions, Developer mode):
//
//   node companion/install-bridge.mjs <extension-id>
//   node companion/install-bridge.mjs --uninstall
//
// It writes the host manifest (allowing only the given extension ID) and registers it: in the registry (HKCU) on
// Windows, in the browsers' NativeMessagingHosts folders elsewhere. It also creates the token the shim reads. Then
// restart Chrome, turn on Claude Code access in Wren, and add the shim to Claude Code:
//
//   claude mcp add wren -- node "<folder>/companion/wren-mcp.mjs"
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'com.wren.bridge';
const here = path.dirname(fileURLToPath(import.meta.url));
const hostScript = path.join(here, 'bridge-host.mjs');
const args = process.argv.slice(2);
const uninstall = args.includes('--uninstall');
const ids = args.filter(a => /^[a-p]{32}$/.test(a));

if (!uninstall && !ids.length) {
  console.error('Usage: node companion/install-bridge.mjs <extension-id>   (the ID is on chrome://extensions)');
  process.exit(1);
}

const home = os.homedir();
const platform = process.platform;
// The same folder as bridge-host.mjs's dataDir(): ~/.wren on Windows, which packaged apps do not redirect.
const dataDir =
  process.env.WREN_DATA_DIR || (platform === 'win32' ? path.join(home, '.wren') : path.join(home, '.config', 'wren'));

/**
 * Whether this process runs inside a packaged Windows app (the Claude desktop app is one): its registry and AppData
 * writes go to the app's private copy, which Chrome never reads. Seen by a probe file: written to AppData, it shows up
 * under Packages\<app>\LocalCache\Local.
 */
function packagedWindows() {
  if (platform !== 'win32' || !process.env.LOCALAPPDATA) return null;
  const name = `wren-probe-${process.pid}`;
  const probe = path.join(process.env.LOCALAPPDATA, name);
  try {
    fs.writeFileSync(probe, '');
    const packages = path.join(process.env.LOCALAPPDATA, 'Packages');
    for (const app of fs.readdirSync(packages)) {
      if (fs.existsSync(path.join(packages, app, 'LocalCache', 'Local', name))) return app;
    }
    return null;
  } catch {
    return null;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

const packaged = packagedWindows();
if (packaged && !process.env.WREN_ALLOW_PACKAGED) {
  console.error(
    `This terminal runs inside the packaged app ${packaged}: Windows keeps its registry changes private, so Chrome would never see the bridge.
` +
      `Run the same command from a normal PowerShell (Start menu → PowerShell):
` +
      `  node "${fileURLToPath(import.meta.url)}" ${process.argv.slice(2).join(' ')}`,
  );
  process.exit(6);
}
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
  fs.rmSync(path.join(dataDir, 'bridge-token'), { force: true });
  fs.rmSync(manifestPath, { force: true });
  console.log('The bridge host is uninstalled. Its token was removed too.');
  process.exit(0);
}

fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

// Chrome starts the host as an executable: a .cmd wrapper on Windows, a shell script elsewhere, each calling this
// Node with the host script, so the host runs with the Node that installed it.
let launcher;
if (platform === 'win32') {
  launcher = path.join(dataDir, 'bridge-host.cmd');
  fs.writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${hostScript}" %*\r\n`);
} else {
  launcher = path.join(dataDir, 'bridge-host.sh');
  fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${hostScript}" "$@"\n`);
  fs.chmodSync(launcher, 0o755);
}

const manifest = {
  name: NAME,
  description: 'Wren bridge: lets Claude Code use Wren’s browser tools, with Wren’s approvals',
  path: launcher,
  type: 'stdio',
  allowed_origins: ids.map(id => `chrome-extension://${id}/`),
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

// Creates the token the shim reads (the host does the same on first start, so this is only to have it ready).
const token = path.join(dataDir, 'bridge-token');
if (!fs.existsSync(token)) {
  const crypto = await import('node:crypto');
  fs.writeFileSync(token, `${crypto.randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
}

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
console.log(`Restart the browser, turn on Claude Code access in Wren, then run:`);
console.log(`  claude mcp add wren -- node "${path.join(here, 'wren-mcp.mjs')}"`);
