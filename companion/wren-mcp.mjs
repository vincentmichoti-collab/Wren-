#!/usr/bin/env node
// wren-mcp: an MCP server over stdio that gives Claude Code (or any MCP client) Wren's browser tools. It holds no browser
// state and makes no decisions: it forwards each tools/list and tools/call to Wren's bridge host through the local pipe,
// and Wren answers with its own tools, approvals and blocked sites. Turn the bridge on in Wren first.
//
//   claude mcp add wren -- node "<path to>/companion/wren-mcp.mjs"
import net from 'node:net';
import { loadOrCreateToken, pipePath } from './bridge-host.mjs';

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const CALL_TIMEOUT_MS = 120_000;
/** wren_run waits for a whole agent task; the extension bounds it itself. */
const RUN_TIMEOUT_MS = 15 * 60_000;
const POLL_MS = 2_000;
const NOT_RUNNING =
  "Wren's browser bridge is not running. Open Wren's Settings → Customize → Connectors and turn on Claude Code access, then try again.";

let socket = null;
let connecting = null;
let nextId = 1;
const waiting = new Map();

/** Connects to the bridge host and checks the token. Resolves with the socket; rejects when not running or denied. */
function connect() {
  if (socket && !socket.destroyed) return Promise.resolve(socket);
  connecting ??= new Promise((resolve, reject) => {
    const token = (() => {
      try {
        return loadOrCreateToken();
      } catch {
        return null;
      }
    })();
    if (!token) return reject(new Error(NOT_RUNNING));
    const s = net.createConnection(pipePath());
    s.setEncoding('utf8');
    let buffer = '';
    let ready = false;
    s.once('connect', () => s.write(`${JSON.stringify({ type: 'hello', token })}\n`));
    s.on('data', chunk => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        const message = JSON.parse(line);
        if (!ready) {
          if (message.type !== 'ready') {
            s.destroy();
            return reject(new Error('Wren refused this connection. Turn Claude Code access off and on again in Wren.'));
          }
          ready = true;
          socket = s;
          return resolve(s);
        }
        const reply = waiting.get(message.id);
        if (!reply) continue;
        waiting.delete(message.id);
        clearTimeout(reply.timer);
        if (message.error) reply.reject(new Error(message.error.message));
        else reply.resolve(message.result);
      }
    });
    s.on('error', () => reject(new Error(NOT_RUNNING)));
    s.on('close', () => {
      socket = null;
      for (const [id, reply] of waiting) {
        clearTimeout(reply.timer);
        reply.reject(new Error("Wren's browser bridge stopped."));
        waiting.delete(id);
      }
    });
  }).finally(() => {
    connecting = null;
  });
  return connecting;
}

/** Sends one request to Wren and waits for its answer. */
async function forward(method, params) {
  const s = await connect();
  const id = nextId++;
  const limit = method === 'tools/call' && params?.name === 'wren_run' ? RUN_TIMEOUT_MS : CALL_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error('Wren did not answer in time.'));
    }, limit);
    waiting.set(id, { resolve, reject, timer });
    s.write(`${JSON.stringify({ id, method, params })}\n`);
  });
}

/** The one tool offered while Wren is not reachable: it says how to turn the bridge on, and checks again. */
const OFFLINE_TOOL = {
  name: 'wren_status',
  description:
    "Whether Wren's browser bridge is reachable, with setup steps when it is not. Wren's own tools appear once it is.",
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

/** Set when tools/list was answered without Wren: once Wren is reachable the client is told to list again. */
let listedOffline = false;
let poll = null;

function notify(method, params = {}) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}
`);
}

/** While offline, tries the pipe every few seconds; the first success refreshes the client's tool list. */
function watchForWren() {
  if (poll) return;
  poll = setInterval(() => {
    connect().then(
      () => {
        clearInterval(poll);
        poll = null;
        if (listedOffline) {
          listedOffline = false;
          notify('notifications/tools/list_changed');
        }
      },
      () => undefined,
    );
  }, POLL_MS);
  poll.unref?.();
}

function reply(id, body) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`);
}

async function handle(message) {
  const { id, method, params } = message;
  if (id === undefined) return; // notifications (initialized, cancelled) need no answer
  try {
    if (method === 'initialize') {
      const asked = params?.protocolVersion;
      return reply(id, {
        result: {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'wren', version: '0.3.0' },
          instructions:
            "Wren drives the user's own Chrome, fast. See the page with look (controls, surfaces and covers with x/y, in milliseconds; look with wait first waits for the page to change), act with point (mouse at x/y: click, double, right, drag, wheel) and key (text and keys into the focused field), open pages with navigate and tabs, and read or screenshot when you need text or an image. Put several actions in one turn when you know them. Writes and payments need the user's approval in Wren's side panel.",
        },
      });
    }
    if (method === 'ping') return reply(id, { result: {} });
    if (method === 'tools/list') {
      try {
        const result = await forward('tools/list', {});
        return reply(id, { result });
      } catch {
        listedOffline = true;
        watchForWren();
        return reply(id, { result: { tools: [OFFLINE_TOOL] } });
      }
    }
    if (method === 'tools/call') {
      try {
        const result = await forward('tools/call', params ?? {});
        return reply(id, { result });
      } catch (error) {
        watchForWren();
        return reply(id, {
          result: { content: [{ type: 'text', text: String(error.message ?? error) }], isError: true },
        });
      }
    }
    return reply(id, { error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (error) {
    return reply(id, { error: { code: -32000, message: String(error.message ?? error) } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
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
    void handle(message);
  }
});
process.stdin.on('end', () => {
  socket?.destroy();
  process.exit(0);
});
