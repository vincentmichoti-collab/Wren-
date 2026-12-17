// Live updates for the self-improving loop (WREN-LOOP.md, step 4): watches the source, and after a real change builds
// dist/ (the same build as `pnpm build:dev`) and reloads Wren in Chrome through the bridge, so a fix is live without
// anyone pressing a button.
//
// A reload restarts the extension: its side panel closes and a running task stops. So a reload happens only when
// it is worth it and safe:
// - a change counts only when a file's contents changed (Windows reports file events for reads and same-content
//   writes too, which used to reload Wren with nothing changed);
// - a build whose output is the same as what Wren runs is not reloaded;
// - while Wren is running a task, the reload waits until it is idle.
//   node companion/live.mjs
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WATCH = ['src', 'entrypoints', 'public'];
const QUIET_MS = 400;
const IDLE_CHECK_MS = 5_000;

let timer = null;
let building = false;
let again = false;
const changed = new Set();
/** Each watched file's contents hash, so an event without a change is ignored. */
const hashes = new Map();

const hashOf = file => {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return 'gone';
  }
};

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else hashes.set(full, hashOf(full));
  }
}

/** The built extension's own files, hashed together: equal output means Wren already runs this code. */
function distHash() {
  const hash = crypto.createHash('sha1');
  const visit = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (/\.(js|html|json|css)$/.test(entry.name)) hash.update(entry.name).update(fs.readFileSync(full));
    }
  };
  try {
    visit(path.join(root, 'dist'));
  } catch {
    return '';
  }
  return hash.digest('hex');
}

function run(cmd, args) {
  return new Promise(resolve => {
    const win = process.platform === 'win32' && cmd === 'corepack';
    const child = spawn(win ? 'corepack.cmd' : cmd, args, { cwd: root, shell: win, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', d => (out += d));
    child.stderr.on('data', d => (out += d));
    child.on('close', code => resolve({ code, out }));
  });
}

const call = (tool, args = {}) =>
  run(process.execPath, [path.join(root, 'companion', 'wren-call.mjs'), tool, JSON.stringify(args)]);

/** True while Wren runs a task, so the reload waits; unknown (not connected) counts as idle. */
async function busy() {
  const status = await call('wren_status');
  if (status.code !== 0) return false;
  const line = status.out.split('\n').find(l => l.startsWith('running:')) ?? 'running: nothing';
  return !/running: nothing/.test(line);
}

const time = () => new Date().toLocaleTimeString();
let shipped = distHash();

async function cycle() {
  if (building) {
    again = true;
    return;
  }
  building = true;
  const files = [...changed].map(f => path.relative(root, f));
  changed.clear();
  const t0 = Date.now();
  const built = await run('corepack', ['pnpm', 'build:dev']);
  const buildMs = Date.now() - t0;
  if (built.code !== 0) {
    const errors = built.out
      .split('\n')
      .filter(l => /error/i.test(l))
      .slice(0, 8)
      .join('\n');
    console.log(`${time()} ✗ build failed after ${buildMs} ms (${files.join(', ')})\n${errors}`);
  } else if (distHash() === shipped) {
    console.log(`${time()} · built in ${buildMs} ms, output unchanged: no reload (${files.join(', ')})`);
  } else {
    let waited = 0;
    while (await busy()) {
      if (!waited) console.log(`${time()} · Wren is running a task: the reload waits until it ends`);
      waited += IDLE_CHECK_MS;
      await new Promise(r => setTimeout(r, IDLE_CHECK_MS));
    }
    const reloaded = await call('wren_reload');
    const ok = reloaded.code === 0 || /reloading/i.test(reloaded.out);
    if (ok) shipped = distHash();
    console.log(
      `${time()} ✓ built in ${buildMs} ms, ${ok ? 'Wren reloaded' : 'reload failed (is Wren connected?)'}${waited ? ` after waiting ${Math.round(waited / 1000)} s` : ''} (${files.join(', ')})`,
    );
  }
  building = false;
  if (again) {
    again = false;
    if (changed.size) void cycle();
  }
}

for (const dir of WATCH) {
  const base = path.join(root, dir);
  walk(base);
  fs.watch(base, { recursive: true }, (_event, name) => {
    if (!name || /__tests__|\.test\.|~$|\.swp$|\.tmp$/.test(String(name))) return;
    const file = path.join(base, String(name));
    try {
      if (fs.statSync(file).isDirectory()) return;
    } catch {
      // Deleted: counts as a change below.
    }
    const now = hashOf(file);
    if (hashes.get(file) === now) return;
    hashes.set(file, now);
    changed.add(file);
    clearTimeout(timer);
    timer = setTimeout(() => void cycle(), QUIET_MS);
  });
}
console.log(
  `Watching ${WATCH.join(', ')}: a real change builds; Wren reloads only when the output changed and it is idle.`,
);
