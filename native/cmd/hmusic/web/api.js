const meta = document.querySelector('meta[name="hmusic-token"]');
export const TOKEN = meta ? meta.getAttribute('content') || '' : '';

export async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (TOKEN) headers.set('X-HMusic-Token', TOKEN);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(path, { ...options, headers });
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!resp.ok) {
    throw new Error((data && data.error) || `请求失败 (${resp.status})`);
  }
  return data;
}

export function coverUrl(raw) {
  if (!raw || !raw.startsWith('https://')) return '';
  return `/api/cover?url=${encodeURIComponent(raw)}&token=${encodeURIComponent(TOKEN)}`;
}

export function connectSocket(onMessage) {
  let ws = null;
  let closed = false;
  let timer = null;

  function open() {
    if (closed) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(TOKEN)}`);
    ws.onmessage = (ev) => {
      try {
        onMessage(JSON.parse(ev.data));
      } catch {
        // ignore malformed frame
      }
    };
    ws.onclose = () => {
      if (!closed) {
        timer = setTimeout(open, 1200);
      }
    };
  }

  open();
  return () => {
    closed = true;
    clearTimeout(timer);
    if (ws) ws.close();
  };
}
