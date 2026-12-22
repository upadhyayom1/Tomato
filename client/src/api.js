export async function request(path, token, payload, headers = {}) {
  const response = await fetch('/api' + path, {
    method: payload ? 'POST' : 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(45000),
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw Error(data?.error?.message || 'Request failed (' + response.status + '). Please retry.');
  return data;
}

// Native EventSource cannot send a bearer token. Parse complete frames across chunks.
export async function streamOrder(id, token, signal, update) {
  const response = await fetch('/api/orders/' + id + '/track', {
    headers: { Authorization: 'Bearer ' + token },
    signal,
  });
  if (!response.ok) throw Error('Tracking unavailable');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done) return;
    pending += value;
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop();
    for (const frame of frames) {
      const line = frame.split('\n').find((line) => line.startsWith('data: '));
      if (line) update(JSON.parse(line.slice(6)));
    }
  }
}
