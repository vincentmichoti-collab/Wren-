#!/usr/bin/env node
// The companion app: a Chrome native-messaging host that runs local MCP servers for Nanobrowser's local connectors.
//
// Chrome starts one copy per connection (one per connector). The extension sends:
//   { type: 'spawn', command, args, env }   start the server
//   { type: 'send', data }                  a JSON-RPC message for the server's stdin
//   { type: 'kill' }                        stop the server
// and receives:
//   { type: 'spawned' }                     the server started
//   { type: 'message', data }               a JSON-RPC message from the server's stdout
//   { type: 'chunk', part, last }           a message over Chrome's 1 MB limit, in parts
//   { type: 'error' | 'exit', message }     the server could not start, or stopped
//
// Native messaging frames are a 4-byte little-endian length and UTF-8 JSON, on stdin and stdout. Only this process
// writes to stdout; the server's stderr is kept (the last lines) for the exit message. Nothing else is listened on:
// no port, no socket. Chrome allows only the extension IDs in the host manifest to start it.
import { spawn } from 'node:child_process';
import { windowsSpawnPlan } from './win-spawn.mjs';

const OUT_MAX = 1024 * 1024 - 1024; // Chrome refuses host messages over 1 MB.
let child = null;
let stderrTail = '';

function write(message) {
  const json = JSON.stringify(message);
  const body = Buffer.from(json, 'utf8');
  if (body.length > OUT_MAX && message.type === 'message') {
    const text = JSON.stringify(message.data);
    const size = 256 * 1024;
    for (let i = 0; i < text.length; i += size) {
      write({ type: 'chunk', part: text.slice(i, i + size), last: i + size >= text.length });
    }
    return;
  }
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

function start({ command, args = [], env = {} }) {
  if (child) return write({ type: 'error', message: 'A server is already running on this connection.' });
  if (typeof command !== 'string' || !command.trim()) return write({ type: 'error', message: 'No command given.' });
  try {
    const list = Array.isArray(args) ? args.map(String) : [];
    const fullEnv = { ...process.env, ...env };
    // Never a shell with an unquoted command line: on Windows the command is resolved and, for a .cmd or .bat
    // launcher (npx, uvx), every argument is quoted and escaped for cmd.exe (win-spawn.mjs).
    const plan =
      process.platform === 'win32'
        ? windowsSpawnPlan(command, list, fullEnv)
        : { file: command, args: list, verbatim: false };
    child = spawn(plan.file, plan.args, {
      env: fullEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsVerbatimArguments: plan.verbatim,
      windowsHide: true,
    });
  } catch (error) {
    return write({ type: 'error', message: `Could not start ${command}: ${error.message}` });
  }
  let spawned = false;
  child.on('spawn', () => {
    spawned = true;
    write({ type: 'spawned' });
  });
  child.on('error', error => {
    write({ type: spawned ? 'exit' : 'error', message: `Could not start ${command}: ${error.message}` });
  });
  child.on('exit', code => {
    const tail = stderrTail.trim().split('\n').slice(-5).join('\n');
    write({ type: 'exit', message: `The server stopped (exit code ${code ?? 'none'}).${tail ? `\n${tail}` : ''}` });
    child = null;
    process.exit(0);
  });
  // The server's stdout: newline-delimited JSON-RPC messages.
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      try {
        write({ type: 'message', data: JSON.parse(line) });
      } catch {
        // Not JSON-RPC (a log line some servers print to stdout): kept with stderr.
        stderrTail = (stderrTail + line + '\n').slice(-4000);
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk).slice(-4000);
  });
}

function handle(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'spawn') start(message);
  else if (message.type === 'send') child?.stdin.write(`${JSON.stringify(message.data)}\n`);
  else if (message.type === 'kill') {
    child?.kill();
    setTimeout(() => process.exit(0), 500);
  }
}

// Chrome's frames on stdin.
let input = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4) {
    const length = input.readUInt32LE(0);
    if (input.length < 4 + length) break;
    const body = input.subarray(4, 4 + length).toString('utf8');
    input = input.subarray(4 + length);
    try {
      handle(JSON.parse(body));
    } catch (error) {
      write({ type: 'error', message: `Bad message: ${error.message}` });
    }
  }
});
// Chrome closed the connection (the connector was closed, or the browser quit): stop the server too.
process.stdin.on('end', () => {
  child?.kill();
  process.exit(0);
});
