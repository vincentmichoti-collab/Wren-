#!/usr/bin/env node
// The yardstick: the same tasks run through the bridge after every change, with time and Wren's own timing line.
// usage: node companion/bench.mjs [task names…]   (no names: every task; WREN_BENCH_WRITE=1 adds the Gmail draft)
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const TASKS = [
  { name: 'meet', url: 'https://mail.google.com/', task: 'Put the mouse cursor on Meet in the left menu.' },
  {
    name: 'frames',
    url: 'https://www.w3schools.com/html/tryit.asp?filename=tryhtml_iframe',
    task: 'What is the heading shown inside the result frame on this page?',
  },
  {
    name: 'canvas',
    url: 'https://excalidraw.com/',
    task: 'Draw a rectangle in the middle of the canvas.',
  },
  {
    name: 'two-sites',
    task: 'What are the latest stable versions of Node.js and Python? Check nodejs.org and python.org.',
  },
  {
    name: 'draft',
    write: true,
    url: 'https://mail.google.com/',
    task: 'Draft an email to my own address with subject "Wren bench" and body "test". Save it as a draft; do not send.',
  },
];

const wanted = process.argv.slice(2);
const rows = [];
for (const t of TASKS) {
  if (wanted.length ? !wanted.includes(t.name) : t.write && !process.env.WREN_BENCH_WRITE) continue;
  const started = Date.now();
  let out = '';
  try {
    out = execFileSync(
      process.execPath,
      [path.join(here, 'wren-call.mjs'), 'wren_run', JSON.stringify({ task: t.task, url: t.url, wait_s: 300 })],
      { encoding: 'utf8', timeout: 330_000 },
    );
  } catch (error) {
    out = String(error.stdout ?? '') + String(error.message ?? error);
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  // Wren's timing line: model calls, model and tool time, tokens, screenshots.
  const timing = out.split('\n').find(l => /turns?|model calls?|tokens/i.test(l)) ?? '';
  const status = /\b(done|finished|completed)\b/i.test(out)
    ? 'done'
    : /error|failed|stopped/i.test(out)
      ? 'failed'
      : '?';
  rows.push({ task: t.name, seconds, status, timing: timing.trim().slice(0, 160) });
  console.error(`${t.name}: ${seconds} s, ${status}`);
}
console.table(rows);
