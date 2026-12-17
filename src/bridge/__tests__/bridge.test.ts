/* eslint-disable @typescript-eslint/no-explicit-any -- the JSON-RPC messages are read by their shape */
// The bridge end to end, without Chrome: the native host runs as a process that speaks Chrome's frames, a stand-in for
// the extension answers its requests, and wren-mcp runs as the MCP client would run it (stdio JSON-RPC).
/* eslint-disable @typescript-eslint/no-explicit-any -- JSON-RPC messages from the child processes are untyped test data. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const hostScript = path.join(root, 'companion', 'bridge-host.mjs');
const shimScript = path.join(root, 'companion', 'wren-mcp.mjs');

let dir: string;
let pipe: string;
let host: ChildProcessWithoutNullStreams | null = null;
const processes: ChildProcessWithoutNullStreams[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wren-bridge-'));
  pipe =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\wren-test-${process.pid}-${Date.now()}`
      : path.join(dir, 'bridge.sock');
});

afterEach(() => {
  for (const p of processes) p.kill();
  processes.length = 0;
  host?.kill();
  host = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

const env = () => ({ ...process.env, WREN_DATA_DIR: dir, WREN_BRIDGE_PIPE: pipe });

/** Native-messaging frame for Chrome's side. */
function frame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Reads the frames the host writes to its stdout (what the extension would receive). */
function frames(stream: NodeJS.ReadableStream, onMessage: (m: any) => void) {
  let buffer = Buffer.alloc(0);
  stream.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const n = buffer.readUInt32LE(0);
      onMessage(JSON.parse(buffer.subarray(4, 4 + n).toString('utf8')));
      buffer = buffer.subarray(4 + n);
    }
  });
}

/** Starts the host as Chrome would, and a stand-in extension that answers its requests with `answer`. */
function startHost(answer: (request: { method: string; params: any }) => unknown) {
  host = spawn(process.execPath, [hostScript], { env: env(), stdio: ['pipe', 'pipe', 'pipe'] });
  processes.push(host);
  frames(host.stdout, message => {
    if (message.type !== 'request') return;
    const outcome = answer(message);
    const reply = (outcome as { error?: unknown }).error
      ? { type: 'response', id: message.id, error: (outcome as { error: unknown }).error }
      : { type: 'response', id: message.id, result: outcome };
    host!.stdin.write(frame(reply));
  });
  return host;
}

/** wren-mcp as Claude Code runs it: send JSON-RPC lines, collect the answers by id. */
function startShim() {
  const shim = spawn(process.execPath, [shimScript], { env: env(), stdio: ['pipe', 'pipe', 'pipe'] });
  processes.push(shim);
  const answers = new Map<number, (m: any) => void>();
  const notices: string[] = [];
  let buffer = '';
  shim.stdout.setEncoding('utf8');
  shim.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      const message = JSON.parse(line);
      if (message.id === undefined) {
        notices.push(message.method);
        continue;
      }
      answers.get(message.id)?.(message);
      answers.delete(message.id);
    }
  });
  const call = (id: number, method: string, params: unknown = {}) =>
    new Promise<any>(resolve => {
      answers.set(id, resolve);
      shim.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  return { shim, call, notices };
}

/** Waits until the host's pipe accepts connections. */
async function waitForPipe(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const ok = await new Promise<boolean>(resolve => {
      const s = net.createConnection(pipe);
      s.once('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.once('error', () => resolve(false));
    });
    if (ok) return;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('the bridge pipe never opened');
}

describe('the bridge, end to end', () => {
  it('lists Wren’s tools and runs a call through the extension, for a client with the token', async () => {
    const seen: Array<{ method: string; params: any }> = [];
    startHost(request => {
      seen.push(request);
      if (request.method === 'tools/list') {
        return { tools: [{ name: 'snapshot', description: 'Outline the page', inputSchema: { type: 'object' } }] };
      }
      return { content: [{ type: 'text', text: `clicked ${request.params.arguments.target}` }], isError: false };
    });
    await waitForPipe();
    const { call } = startShim();

    const init = await call(1, 'initialize', { protocolVersion: '2025-11-25' });
    expect(init.result).toMatchObject({ protocolVersion: '2025-11-25', serverInfo: { name: 'wren' } });

    const list = await call(2, 'tools/list');
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['snapshot']);

    const run = await call(3, 'tools/call', { name: 'click', arguments: { target: 'Next' } });
    expect(run.result).toMatchObject({ isError: false, content: [{ type: 'text', text: 'clicked Next' }] });
    expect(seen.map(s => s.method)).toEqual(['tools/list', 'tools/call']);
  });

  it('refuses a client without the token', async () => {
    startHost(() => ({ tools: [] }));
    await waitForPipe();
    const denied = await new Promise<string>(resolve => {
      const s = net.createConnection(pipe);
      s.setEncoding('utf8');
      s.once('connect', () => s.write(`${JSON.stringify({ type: 'hello', token: 'not-the-token' })}\n`));
      s.on('data', chunk => resolve(String(chunk)));
      s.on('close', () => resolve('closed'));
    });
    expect(denied).toContain('"denied"');
  });

  it('lists only wren_status while Wren is not running, and a call says how to turn it on', async () => {
    const { call } = startShim();
    const list = await call(1, 'tools/list');
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['wren_status']);
    const status = await call(2, 'tools/call', { name: 'wren_status', arguments: {} });
    expect(status.result.isError).toBe(true);
    expect(status.result.content[0].text).toMatch(/not running/);
  });

  it('tells the client to list again once Wren starts the bridge', async () => {
    const { call, notices } = startShim();
    await call(1, 'tools/list');
    startHost(() => ({ tools: [{ name: 'snapshot', description: 'Outline', inputSchema: { type: 'object' } }] }));
    for (let i = 0; i < 100 && !notices.length; i++) await new Promise(r => setTimeout(r, 100));
    expect(notices).toContain('notifications/tools/list_changed');
    const list = await call(2, 'tools/list');
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['snapshot']);
  }, 15_000);
});
