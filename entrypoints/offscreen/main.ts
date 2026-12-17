// The offscreen document: it does the one thing the worker cannot, turning text into a Blob and a URL for
// chrome.downloads, and revokes the URL when the worker says the download ended. It uses only the runtime API.
const urls = new Set<string>();

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.target !== 'offscreen') return;
  if (message.type === 'blob-url') {
    const url = URL.createObjectURL(new Blob([message.content as string], { type: message.mimeType as string }));
    urls.add(url);
    reply({ url });
  } else if (message.type === 'revoke') {
    URL.revokeObjectURL(message.url as string);
    urls.delete(message.url as string);
    reply({ held: urls.size });
  }
});

// Code mode: the sandboxed frame that runs the agent's programs (entrypoints/sandbox). The worker sends a program; its
// tool calls come back here and go to the worker, which runs them through the agent's tool pipeline; the result goes
// back to the worker. "reset" replaces the frame, which ends any program still running in it.
let frame: HTMLIFrameElement | null = null;
let ready: Promise<void> | null = null;
const runs = new Map<string, (result: unknown) => void>();

function sandbox(): Promise<HTMLIFrameElement> {
  if (frame && ready) return ready.then(() => frame!);
  frame = document.createElement('iframe');
  frame.src = chrome.runtime.getURL('sandbox.html');
  ready = new Promise(resolve => {
    const onReady = (event: MessageEvent) => {
      if (event.source === frame?.contentWindow && event.data?.type === 'ready') {
        window.removeEventListener('message', onReady);
        resolve();
      }
    };
    window.addEventListener('message', onReady);
  });
  document.body.appendChild(frame);
  return ready.then(() => frame!);
}

function resetSandbox(): void {
  frame?.remove();
  frame = null;
  ready = null;
  for (const done of runs.values()) done({ ok: false, error: 'stopped', logs: [] });
  runs.clear();
}

window.addEventListener('message', async event => {
  if (!frame || event.source !== frame.contentWindow) return;
  const message = event.data;
  if (message?.type === 'call') {
    const answer = (await chrome.runtime
      .sendMessage({ target: 'code-call', runId: message.id, tool: message.tool, args: message.args })
      .catch((error: unknown) => ({ ok: false, error: String(error) }))) as {
      ok: boolean;
      value?: unknown;
      error?: string;
    };
    frame?.contentWindow?.postMessage({ type: 'callResult', callId: message.callId, ...answer }, '*');
  } else if (message?.type === 'done') {
    runs.get(message.id)?.(message);
    runs.delete(message.id);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.target !== 'code') return;
  if (message.type === 'reset') {
    resetSandbox();
    reply({ ok: true });
    return;
  }
  if (message.type !== 'run') return;
  void sandbox().then(f => {
    runs.set(message.id, reply);
    f.contentWindow?.postMessage({ type: 'run', id: message.id, code: message.code, tools: message.tools }, '*');
  });
  return true;
});
