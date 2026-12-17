#!/usr/bin/env node
// brain: a stand-in model server, so Claude Code can be Wren's model while it tests Wren. Wren talks to it as to any
// OpenAI-compatible server (Settings → Providers → OpenAI-compatible, base URL http://127.0.0.1:8765/v1, any key,
// model "claude-bridge"); each request waits until the brain answers it from the shell:
//
//   node companion/brain.mjs serve            the server (keep it running)
//   node companion/brain.mjs next [seconds]   wait for Wren's next request; prints only what is new since the last one
//   node companion/brain.mjs reply '<json>'   answer it: {"text": "...", "calls": [{"name": "click", "args": {...}}]}
//   node companion/brain.mjs stats            one line per turn: request size and its parts, brain and Wren time
//
// Every request is saved whole under ~/.wren/brain/ and measured there, so the numbers are what any model would get.
// Only the extension's own origin may send requests: a web page cannot queue turns. The connection test's probes are
// answered here without the brain.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.WREN_BRAIN_PORT) || 8765;
const DIR = path.join(os.homedir(), '.wren', 'brain');
const MODEL = 'claude-bridge';
const SHOW_RESULT_CHARS = Number(process.env.WREN_BRAIN_SHOW) || 4_000;

const [, , command = 'serve', arg] = process.argv;
fs.mkdirSync(DIR, { recursive: true });

if (command === 'serve') serve();
else if (command === 'next') await client('GET', `/brain/next?wait=${Number(arg) || 600}`);
else if (command === 'reply')
  await client('POST', '/brain/reply', arg?.startsWith('@') ? fs.readFileSync(arg.slice(1), 'utf8') : arg);
else if (command === 'stats') await client('GET', '/brain/stats');
else {
  console.error('usage: brain.mjs serve | next [seconds] | reply <json|@file> | stats');
  process.exit(2);
}

async function client(method, route, body) {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}${route}`, {
      method,
      body,
      headers: { 'content-type': 'application/json' },
    });
    process.stdout.write(await res.text());
    if (!res.ok) process.exit(1);
  } catch (error) {
    console.error(
      `brain: the server is not running (${error.cause?.code ?? error.message}). Start: node companion/brain.mjs serve`,
    );
    process.exit(4);
  }
}

function serve() {
  /** Requests from Wren waiting for the brain, oldest first. */
  const queue = [];
  /** The request handed to the brain and not yet answered. */
  let current = null;
  /** Long-polls from `next` waiting for a request. */
  const waiters = [];
  /** What the brain was last shown, to print only what is new. */
  let shown = { system: '', tools: '', messages: [] };
  let turn = 0;
  let lastReplyAt = 0;
  const stats = [];

  const handOut = () => {
    while (waiters.length && queue.length && !current) {
      current = queue.shift();
      current.handedAt = Date.now();
      const waiter = waiters.shift();
      clearTimeout(waiter.timer);
      waiter.res.end(render(current));
    }
  };

  const render = item => {
    const b = item.body;
    const lines = [
      `── turn ${item.turn} · request ${fmt(item.size.total)} chars (system ${fmt(item.size.system)}, tools ${fmt(item.size.tools)} in ${(b.tools ?? []).length}, messages ${fmt(item.size.messages)} in ${b.messages.length}, images ${item.size.images})`,
    ];
    const system = b.messages
      .filter(m => m.role === 'system')
      .map(m => text(m.content))
      .join('\n');
    const tools = JSON.stringify(b.tools ?? []);
    if (system !== shown.system) lines.push('[system]', system);
    if (tools !== shown.tools) {
      lines.push(`[tools] ${(b.tools ?? []).length}`);
      for (const t of b.tools ?? []) {
        const f = t.function ?? t;
        const props = Object.entries(f.parameters?.properties ?? {}).map(
          ([k, v]) =>
            `${k}${(f.parameters?.required ?? []).includes(k) ? '' : '?'}:${v.type ?? (v.enum ? v.enum.join('|') : v.anyOf ? 'any' : 'obj')}`,
        );
        lines.push(`  ${f.name}(${props.join(', ')}) — ${(f.description ?? '').slice(0, 160)}`);
      }
    }
    const msgs = b.messages.filter(m => m.role !== 'system');
    let same = 0;
    while (same < msgs.length && same < shown.messages.length && JSON.stringify(msgs[same]) === shown.messages[same])
      same++;
    if (same < shown.messages.length)
      lines.push(`[history rewritten: ${shown.messages.length} messages before, ${same} kept as they were]`);
    for (const [i, m] of msgs.entries()) {
      if (i < same) continue;
      lines.push(...renderMessage(m, item.turn, i));
    }
    shown = { system, tools, messages: msgs.map(m => JSON.stringify(m)) };
    lines.push('── reply with: node companion/brain.mjs reply \'{"text":"…","calls":[{"name":"…","args":{}}]}\'');
    return lines.join('\n') + '\n';
  };

  const renderMessage = (m, turnNo, index) => {
    const out = [];
    if (m.role === 'assistant') {
      const calls = (m.tool_calls ?? []).map(c => `${c.function.name}(${c.function.arguments})`);
      out.push(`[assistant] ${text(m.content)}${calls.length ? ` → ${calls.join('; ')}` : ''}`);
    } else if (m.role === 'tool') {
      const t = text(m.content);
      out.push(
        `[result ${m.tool_call_id}] ${t.length > SHOW_RESULT_CHARS ? `${t.slice(0, SHOW_RESULT_CHARS)} … (${fmt(t.length)} chars in all)` : t}`,
      );
    } else {
      const parts = Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }];
      for (const [j, p] of parts.entries()) {
        if (p.type === 'text') out.push(`[${m.role}] ${p.text}`);
        else if (p.type === 'image_url') {
          const url = p.image_url?.url ?? '';
          const ext = url.startsWith('data:image/png') ? 'png' : 'jpg';
          const file = path.join(DIR, `turn${turnNo}-m${index}-${j}.${ext}`);
          fs.writeFileSync(file, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
          out.push(`[${m.role} image] ${file} (${fmt(Math.round((url.length * 3) / 4))} bytes)`);
        }
      }
    }
    return out;
  };

  const measure = body => {
    const system = body.messages.filter(m => m.role === 'system').reduce((n, m) => n + text(m.content).length, 0);
    const tools = JSON.stringify(body.tools ?? []).length;
    let images = 0;
    let imageChars = 0;
    let messages = 0;
    for (const m of body.messages) {
      if (m.role === 'system') continue;
      if (Array.isArray(m.content))
        for (const p of m.content) {
          if (p.type === 'image_url') {
            images++;
            imageChars += (p.image_url?.url ?? '').length;
          } else messages += JSON.stringify(p).length;
        }
      else messages += JSON.stringify(m).length;
      if (m.tool_calls) messages += JSON.stringify(m.tool_calls).length;
    }
    return { total: system + tools + messages, system, tools, messages, images, imageChars };
  };

  const probe = body => {
    const system = body.messages.find(m => m.role === 'system');
    const s = system ? text(system.content) : '';
    if (s.startsWith('You are testing a tool connection'))
      return { calls: [{ name: 'report_status', args: { status: 'ok' } }] };
    if (s === 'Answer in one word.') return { text: 'Red' };
    return null;
  };

  const answer = (item, reply) => {
    const { res, body } = item;
    const calls = (reply.calls ?? []).map((c, i) => ({
      index: i,
      id: `call_${item.turn}_${i}`,
      type: 'function',
      function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
    }));
    const content = reply.text ?? '';
    const finish = calls.length ? 'tool_calls' : 'stop';
    const usage = {
      prompt_tokens: Math.round((item.size.total + item.size.imageChars / 8) / 4),
      completion_tokens: Math.round((content.length + JSON.stringify(calls).length) / 4),
    };
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
    const base = { id: `brain-${item.turn}`, created: Math.floor(Date.now() / 1000), model: MODEL };
    clearInterval(item.ping);
    if (body.stream) {
      const send = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const chunk = (delta, finish_reason = null) => ({
        ...base,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason }],
      });
      send(chunk({ role: 'assistant', content: content || '' }));
      if (calls.length) send(chunk({ tool_calls: calls }));
      send(chunk({}, finish));
      send({ ...base, object: 'chat.completion.chunk', choices: [], usage });
      res.end('data: [DONE]\n\n');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: content || null,
                ...(calls.length ? { tool_calls: calls.map(({ index, ...c }) => c) } : {}),
              },
              finish_reason: finish,
            },
          ],
          usage,
        }),
      );
    }
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const origin = req.headers.origin;
    // Wren's worker sends its chrome-extension:// origin; the brain's own shell sends none. Pages are refused.
    if (origin && !origin.startsWith('chrome-extension://')) {
      res.writeHead(403).end('origin not allowed');
      return;
    }
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-headers', '*');
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
    }
    if (url.pathname.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: MODEL, object: 'model', owned_by: 'brain', context_length: 200000 }],
        }),
      );
    }
    if (url.pathname.endsWith('/chat/completions') && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return res.writeHead(400).end('bad json');
      }
      const auto = probe(body);
      const item = { res, body, at: Date.now(), size: measure(body), turn: auto ? 0 : ++turn };
      if (auto) return answer(item, auto);
      fs.writeFileSync(path.join(DIR, `turn${item.turn}.json`), raw);
      item.wrenMs = lastReplyAt ? item.at - lastReplyAt : 0;
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        // SSE comments keep the connection open while the brain thinks; parsers ignore them.
        item.ping = setInterval(() => res.write(': thinking\n\n'), 5_000);
      }
      req.on('close', () => {
        if (res.writableEnded) return;
        clearInterval(item.ping);
        const i = queue.indexOf(item);
        if (i >= 0) queue.splice(i, 1);
        if (current === item) current = null;
        item.dropped = true;
      });
      queue.push(item);
      return handOut();
    }
    if (url.pathname === '/brain/next') {
      const waitMs = Math.min(Number(url.searchParams.get('wait')) || 600, 3_600) * 1000;
      if (current && !current.dropped)
        return res.end(
          `(turn ${current.turn} is still waiting for your reply)\n` + render({ ...current, body: current.body }),
        );
      current = null;
      const waiter = {
        res,
        timer: setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          res.end('(no request from Wren yet)\n');
        }, waitMs),
      };
      waiters.push(waiter);
      return handOut();
    }
    if (url.pathname === '/brain/reply' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      if (!current || current.dropped)
        return res.writeHead(409).end('no request is waiting for a reply (Wren stopped it, or it was answered)\n');
      let reply;
      try {
        reply = JSON.parse(raw);
      } catch (error) {
        return res.writeHead(400).end(`reply is not JSON: ${error.message}\n`);
      }
      const item = current;
      current = null;
      answer(item, reply);
      lastReplyAt = Date.now();
      const row = {
        turn: item.turn,
        ...item.size,
        brainMs: lastReplyAt - item.handedAt,
        wrenMs: item.wrenMs,
        calls: (reply.calls ?? []).length,
      };
      stats.push(row);
      fs.appendFileSync(path.join(DIR, 'turns.tsv'), `${new Date().toISOString()}\t${Object.values(row).join('\t')}\n`);
      return res.end(`sent turn ${item.turn}: ${row.calls} call(s)\n`);
    }
    if (url.pathname === '/brain/stats') {
      const head = 'turn\ttotal\tsystem\ttools\tmessages\timages\timageChars\tbrainMs\twrenMs\tcalls';
      return res.end([head, ...stats.map(r => Object.values(r).join('\t'))].join('\n') + '\n');
    }
    res.writeHead(404).end('not found');
  });
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.listen(PORT, '127.0.0.1', () =>
    console.log(`brain on http://127.0.0.1:${PORT}/v1 · model ${MODEL} · requests saved in ${DIR}`),
  );
}

function text(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (p.type === 'text' ? p.text : '')).join('');
  return '';
}

function fmt(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}
