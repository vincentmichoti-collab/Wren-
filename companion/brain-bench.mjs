#!/usr/bin/env node
// The harness bench: a scripted brain plays Wren's model on a local page, so a run measures Wren alone (no model
// thinking, no network, no tokens). It starts a run through the bridge with the model `claude-bridge` (brain.mjs must
// be serving), answers each request from a script, and prints per turn: Wren's time (reply sent → next request),
// request size, images, and what went wrong. Same page, same moves every time, so two builds compare exactly.
//
// Needs `pnpm fixtures` (port 8787) and `node companion/brain.mjs serve` running.
//   node companion/brain-bench.mjs [label]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRAIN = `http://127.0.0.1:${Number(process.env.WREN_BRAIN_PORT) || 8765}`;
const PAGE = process.env.BENCH_PAGE || 'http://localhost:8787/bench-board.html';
const PROVIDER = process.env.BENCH_PROVIDER || '89cf3f30-2c35-4a3c-a801-3199e5e4a2f7';
const MOVES = [
  ['e2', 'e4'],
  ['d2', 'd4'],
  ['g1', 'f3'],
  ['f1', 'c4'],
  ['b1', 'c3'],
];
/** Where the page draws its board, as a screenshot would show it: used only when Wren does not report the board. */
const SEEN_BY_EYE = { x: 40, y: 60, w: 480, h: 480 };
const label = process.argv[2] || 'run';

const get = async route => (await fetch(BRAIN + route)).text();
const post = async (route, body) => (await fetch(BRAIN + route, { method: 'POST', body: JSON.stringify(body) })).text();

for (const [name, url] of [
  ['brain.mjs', `${BRAIN}/v1/models`],
  ['fixture server', PAGE],
]) {
  try {
    if (!(await fetch(url)).ok) throw new Error('not ok');
  } catch {
    console.error(`${name} is not answering at ${url}`);
    process.exit(2);
  }
}

// Finish runs left from earlier: any waiting request is told it is done, until none is left.
for (let i = 0; i < 20; i++) {
  const left = await get('/brain/next?wait=2');
  if (!/request [\d.]+K? chars/.test(left)) break;
  await post('/brain/reply', {
    calls: [{ name: 'done', args: { outcome: 'partial', summary: 'Stopped by the bench.' } }],
  });
}

const task = 'Play the first 5 moves as White on this board, then stop.';
const run = spawn(
  process.execPath,
  [
    path.join(HERE, 'wren-call.mjs'),
    'wren_run',
    JSON.stringify({ task, url: PAGE, model: 'claude-bridge', providerId: PROVIDER, wait_s: 0 }),
  ],
  { stdio: 'ignore' },
);
run.unref();

const square = (box, sq) => ({
  x: Math.round(box.x + ('abcdefgh'.indexOf(sq[0]) + 0.5) * (box.w / 8)),
  y: Math.round(box.y + (8 - Number(sq[1]) + 0.5) * (box.h / 8)),
});

const rows = [];
let box = null;
let move = 0;
let sentAt = Date.now();
let waitSupported = true;
const t0 = Date.now();
for (let turn = 1; turn <= 30; turn++) {
  const text = await get('/brain/next?wait=90');
  const arrived = Date.now();
  const head = /request ([\d.]+K?) chars.*?images (\d+)/.exec(text);
  if (!head) {
    console.error(`no request from Wren (turn ${turn}):\n${text.slice(0, 400)}`);
    break;
  }
  const row = { turn, wrenMs: arrived - sentAt, chars: head[1], images: Number(head[2]), note: '' };
  // A summary request (compaction) is answered and counted, not played.
  if (/write the summary now|You write the working notes/.test(text)) {
    row.note = 'compaction call';
    rows.push(row);
    await post('/brain/reply', { text: '## Progress\nPlaying the bench moves.\n## Next steps\nContinue.' });
    sentAt = Date.now();
    continue;
  }
  if (/error INVALID_ARGUMENT[^\n]*\n[^\n]*wait/i.test(text) || /Unrecognized key[^\n]*wait/.test(text))
    waitSupported = false;
  if (!box) {
    const m = /surface «[^»]*» box \((\d+),(\d+)\) (\d+)×(\d+)/.exec(text);
    if (m) box = { x: +m[1], y: +m[2], w: +m[3], h: +m[4] };
  }
  const stale = /viewport is .* not .* as when you last looked/.test(text);
  let reply;
  if (!box && !rows.some(r => r.note.includes('screenshot'))) {
    row.note = 'board not reported: screenshot';
    reply = { calls: [{ name: 'screenshot', args: {} }] };
  } else if (move >= MOVES.length) {
    row.note = 'done';
    reply = { calls: [{ name: 'done', args: { outcome: 'success', summary: 'Played 5 moves.' } }] };
  } else {
    if (!box) box = SEEN_BY_EYE;
    if (stale) row.note = 'stale x/y refused; ';
    const [a, b] = MOVES[move++];
    const after = waitSupported ? { name: 'look', args: { wait: 3000 } } : { name: 'screenshot', args: {} };
    row.note += `${a}-${b}${waitSupported ? '' : ' (no look wait: screenshot)'}`;
    reply = {
      calls: [{ name: 'point', args: square(box, a) }, { name: 'point', args: square(box, b) }, after],
    };
  }
  rows.push(row);
  await post('/brain/reply', reply);
  sentAt = Date.now();
  if (row.note === 'done') break;
}

const totalMs = Date.now() - t0;
const wren = rows.reduce((n, r) => n + r.wrenMs, 0);
console.log(
  `\nbench ${label}: ${rows.length} turns · ${(totalMs / 1000).toFixed(1)} s total · Wren ${(wren / 1000).toFixed(1)} s`,
);
console.log('turn\twren ms\trequest\timages\tnote');
for (const r of rows) console.log(`${r.turn}\t${r.wrenMs}\t${r.chars}\t${r.images}\t${r.note}`);
fs.appendFileSync(
  path.join(HERE, '..', 'bench-results.tsv'),
  `${new Date().toISOString()}\t${label}\tturns ${rows.length}\ttotal ${totalMs}\twren ${wren}\t${rows.map(r => `${r.wrenMs}/${r.chars}/${r.images}`).join(' ')}\n`,
);
