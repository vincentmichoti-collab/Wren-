// Discovery on this computer (WREN-LOOP.md, step 2): reads the problems Wren found in its own runs (wren_problems,
// plain code, no model tokens) and writes them to PROBLEMS.md, the file a Claude Code session reads first to pick the
// next fix. With --watch it checks every minute and prints a line when a problem appears or is resolved.
//   node companion/discover.mjs           write PROBLEMS.md once
//   node companion/discover.mjs --watch   keep it current
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'PROBLEMS.md');
const EVERY_MS = 60_000;

function problems() {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(root, 'companion', 'wren-call.mjs'), 'wren_problems', '{}'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', d => (out += d));
    child.on('close', code => resolve(code === 0 ? out.trim() : null));
  });
}

/** The open problems' titles, to say what changed since the last check. */
const titles = text =>
  new Set(
    text
      .split('\n')
      .filter(l => /^\d+\. /.test(l))
      .map(l => l.replace(/^\d+\. /, '').replace(/ · cost .*/, '')),
  );

let last = null;

async function check() {
  const text = await problems();
  if (text === null) {
    console.log(`${new Date().toLocaleTimeString()} · Wren is not connected; trying again in a minute`);
    return;
  }
  fs.writeFileSync(
    OUT,
    `# Wren's problems\n\nFound by Wren from its own runs (\`wren_problems\`), ${new Date().toISOString().slice(0, 16)}. ` +
      'Fix the first open one at its cause, measure before and after, and keep the change only if the numbers improve ' +
      '(WREN-LOOP.md).\n\n```\n' +
      text +
      '\n```\n',
  );
  const now = titles(text);
  if (last) {
    for (const t of now) if (!last.has(t)) console.log(`${new Date().toLocaleTimeString()} · new: ${t}`);
    for (const t of last) if (!now.has(t)) console.log(`${new Date().toLocaleTimeString()} · gone: ${t}`);
  } else {
    console.log(text.split('\n')[0]);
  }
  last = now;
}

await check();
if (process.argv.includes('--watch')) setInterval(() => void check(), EVERY_MS);
