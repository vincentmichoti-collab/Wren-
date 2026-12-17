#!/usr/bin/env node
// wren-call: calls one of Wren's bridge tools from a shell, for testing Wren in the user's own Chrome without an MCP
// client. It speaks to the bridge host over the same local pipe and token as wren-mcp.mjs.
//
//   node companion/wren-call.mjs list
//   node companion/wren-call.mjs wren_status
//   node companion/wren-call.mjs wren_run '{"task":"Open example.com and read the title"}'
//
// Text goes to stdout. Pictures (wren_capture) are saved as files and their paths printed; WREN_OUT sets the folder.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadOrCreateToken, pipePath } from './bridge-host.mjs';

const [, , tool, rawArgs] = process.argv;
if (!tool) {
  console.error('usage: wren-call.mjs <tool|list> [json arguments]');
  process.exit(2);
}
const args = rawArgs ? JSON.parse(rawArgs) : {};
// `batch '[{"name":"look","args":{}}, …]'`: several calls over one connection, in order, so Node starts once.
const calls = tool === 'batch' ? args.map(c => ({ name: c.name, args: c.args ?? {} })) : [{ name: tool, args }];
let next = 0;
let failed = false;
const send = () => {
  const c = calls[next];
  const request =
    c.name === 'list'
      ? { id: next + 1, method: 'tools/list', params: {} }
      : { id: next + 1, method: 'tools/call', params: { name: c.name, arguments: c.args } };
  socket.write(`${JSON.stringify(request)}\n`);
};
const TIMEOUT_MS = Number(process.env.WREN_TIMEOUT_MS) || 15 * 60_000;

const socket = net.createConnection(pipePath());
socket.setEncoding('utf8');
let buffer = '';
let ready = false;
const timer = setTimeout(() => {
  console.error('wren-call: no answer in time');
  process.exit(3);
}, TIMEOUT_MS);

socket.once('connect', () => socket.write(`${JSON.stringify({ type: 'hello', token: loadOrCreateToken() })}\n`));
socket.on('error', error => {
  console.error(
    `wren-call: the bridge is not running (${error.code ?? error.message}). Turn on Claude Code access in Wren, and restart Chrome once after installing the bridge.`,
  );
  process.exit(4);
});
socket.on('data', chunk => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (!ready) {
      if (message.type !== 'ready') {
        console.error('wren-call: Wren refused the token');
        process.exit(5);
      }
      ready = true;
      send();
      continue;
    }
    if (message.id !== next + 1) continue;
    if (calls.length > 1) console.log(`── ${calls[next].name}`);
    finish(message, calls[next].name);
    next++;
    if (next < calls.length) send();
    else {
      clearTimeout(timer);
      process.exit(failed ? 1 : 0);
    }
  }
});

function finish(message, name) {
  if (message.error) {
    console.error(`error: ${message.error.message}`);
    failed = true;
    return;
  }
  const result = message.result;
  if (name === 'list') {
    for (const t of result.tools) console.log(`${t.name} — ${t.description.split('. ')[0]}`);
    return;
  }
  const out = process.env.WREN_OUT || path.join(os.tmpdir(), 'wren-captures');
  for (const [n, part] of (result.content ?? []).entries()) {
    if (part.type === 'text') console.log(part.text);
    else if (part.type === 'image') {
      fs.mkdirSync(out, { recursive: true });
      const file = path.join(out, `${name}-${Date.now()}-${n}.${part.mimeType === 'image/png' ? 'png' : 'jpg'}`);
      fs.writeFileSync(file, Buffer.from(part.data, 'base64'));
      console.log(`[image saved] ${file}`);
    }
  }
  if (result.isError) failed = true;
}
