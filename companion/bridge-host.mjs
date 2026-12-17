#!/usr/bin/env node
// Wren's bridge host: the native-messaging host that lets an outside MCP client (Claude Code, through wren-mcp.mjs) use
// Wren's browser tools. Chrome starts it when the extension turns Claude Code access on, and stops it when the
// extension disconnects.
//
//   Chrome (native messaging, 4-byte little-endian length + UTF-8 JSON on stdin/stdout)
//     extension → host:  { type: 'response', id, result } | { type: 'response', id, error }
//     host → extension:  { type: 'request', id, method, params }      (method: tools/list | tools/call)
//   wren-mcp.mjs (newline-delimited JSON on a local pipe, Windows named pipe or a Unix socket)
//     shim → host:  { type: 'hello', token }  then  { id, method, params }
//     host → shim:  { type: 'ready' } | { type: 'denied' }  then  { id, result } | { id, error }
//
// The pipe is reachable only by this user (the pipe name and the Unix socket's folder are per user) and only with the
// token in the user's data folder, which the installer writes. The host listens on nothing else and makes no network
// connection. Nothing reaches the browser except through the extension's own tool handler, which applies the same
// approvals as the side panel.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startClaude, stopClaude, warmClaude } from './claude-runner.mjs';

const REQUEST_TIMEOUT_MS = 120_000;
/** Developer tools that wait for a whole task; the extension bounds their wait itself (at most 14 minutes). */
const LONG_TOOLS = new Set(['wren_run', 'wren_result', 'wren_stop']);
const LONG_TIMEOUT_MS = 15 * 60_000;

/**
 * The folder the host, the shim and the installer share: the token and, off Windows, the socket. On Windows it is
 * ~/.wren, not AppData: a process started by a packaged app (the Claude desktop app, from the Microsoft Store or MSIX)
 * sees a private copy of AppData, so a token written there by the shim would not be the one Chrome's host reads.
 */
export function dataDir() {
  if (process.env.WREN_DATA_DIR) return process.env.WREN_DATA_DIR;
  if (process.platform === 'win32') return path.join(os.homedir(), '.wren');
  return path.join(os.homedir(), '.config', 'wren');
}

/** The pipe the shim connects to: a named pipe per user on Windows, a socket in the user's folder elsewhere. */
export function pipePath() {
  if (process.env.WREN_BRIDGE_PIPE) return process.env.WREN_BRIDGE_PIPE;
  if (process.platform === 'win32') return `\\\\.\\pipe\\wren-bridge-${os.userInfo().username}`;
  return path.join(dataDir(), 'bridge.sock');
}

export function tokenPath() {
  return path.join(dataDir(), 'bridge-token');
}

/** The shared secret. Created once, readable by this user only (the folder is the user's own). */
export function loadOrCreateToken() {
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  try {
    return fs.readFileSync(tokenPath(), 'utf8').trim();
  } catch {
    const token = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(tokenPath(), `${token}\n`, { mode: 0o600 });
    return token;
  }
}

/** Splits a stream of native-messaging frames (length-prefixed JSON). */
export function frameReader(onMessage) {
  let buffer = Buffer.alloc(0);
  return chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (buffer.length < 4 + length) break;
      const body = buffer.subarray(4, 4 + length).toString('utf8');
      buffer = buffer.subarray(4 + length);
      try {
        onMessage(JSON.parse(body));
      } catch {
        // A frame that is not JSON is dropped; the extension sends only JSON.
      }
    }
  };
}

/** One native-messaging frame for Chrome. */
export function frame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Starts the host: the pipe for shims, and the frames to and from the extension. Returns the server for tests. */
export function startHost({ input = process.stdin, output = process.stdout, token = loadOrCreateToken() } = {}) {
  const pending = new Map(); // host id → { socket, id, timer }
  let nextId = 1;
  const toExtension = message => output.write(frame(message));
  // Claude Code was used from the panel before: a process is started now, so the first task does not wait for it.
  if (fs.existsSync(path.join(dataDir(), 'claude-work'))) setTimeout(warmClaude, 2_000).unref?.();

  input.on(
    'data',
    frameReader(message => {
      // The side panel's "Claude Code" model: run a task with the user's own Claude Code, or stop it.
      if (message?.type === 'claude-run') return startClaude(message.id, message, toExtension);
      if (message?.type === 'claude-stop') return stopClaude(message.id);
      if (message?.type !== 'response') return;
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      clearTimeout(waiting.timer);
      const reply = message.error
        ? { id: waiting.id, error: message.error }
        : { id: waiting.id, result: message.result };
      if (!waiting.socket.destroyed) waiting.socket.write(`${JSON.stringify(reply)}\n`);
    }),
  );

  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    let buffer = '';
    let authorized = false;
    socket.on('data', chunk => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!authorized) {
          const given = Buffer.from(String(message?.token ?? ''));
          const expected = Buffer.from(token);
          const ok =
            message?.type === 'hello' && given.length === expected.length && crypto.timingSafeEqual(given, expected);
          socket.write(`${JSON.stringify({ type: ok ? 'ready' : 'denied' })}\n`);
          if (!ok) return socket.end();
          authorized = true;
          continue;
        }
        if (message?.id === undefined || typeof message.method !== 'string') continue;
        const hostId = nextId++;
        const timer = setTimeout(
          () => {
            if (!pending.delete(hostId)) return;
            if (!socket.destroyed) {
              socket.write(
                `${JSON.stringify({ id: message.id, error: { code: -32000, message: 'Wren did not answer in time.' } })}\n`,
              );
            }
          },
          LONG_TOOLS.has(message.params?.name) ? LONG_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
        );
        pending.set(hostId, { socket, id: message.id, timer });
        toExtension({ type: 'request', id: hostId, method: message.method, params: message.params ?? {} });
      }
    });
    socket.on('close', () => {
      for (const [hostId, waiting] of pending) {
        if (waiting.socket === socket) {
          clearTimeout(waiting.timer);
          pending.delete(hostId);
        }
      }
    });
    socket.on('error', () => undefined);
  });

  if (process.platform !== 'win32' && fs.existsSync(pipePath())) {
    // A socket left by a host that stopped: no one listens on it any more, so it can be replaced.
    fs.rmSync(pipePath(), { force: true });
  }
  server.listen(pipePath(), () => {
    if (process.platform !== 'win32') fs.chmodSync(pipePath(), 0o600);
  });
  server.on('error', error => {
    process.stderr.write(`wren bridge: ${error.message}\n`);
    process.exit(1);
  });

  // Chrome closed the port (Claude Code access was turned off, or the browser quit): stop listening and exit.
  input.on('end', () => {
    server.close();
    process.exit(0);
  });
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) startHost();
