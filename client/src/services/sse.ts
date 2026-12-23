import { API_BASE_URL } from './api';

export interface SseSubscriptionOptions {
  path: string;
  token: string;
  onEvent: (event: string, data: unknown) => void;
  onStateChange?: (state: 'connecting' | 'open' | 'reconnecting' | 'closed' | 'error') => void;
  maxRetries?: number;
}

/**
 * Fetch-based authenticated Server-Sent Events (SSE) subscriber.
 * Uses Authorization Bearer headers (not supported by native EventSource)
 * with exponential backoff reconnection and clean AbortController teardown.
 */
export function subscribeAuthenticatedSSE(options: SseSubscriptionOptions): () => void {
  const { path, token, onEvent, onStateChange, maxRetries = 5 } = options;
  const controller = new AbortController();
  let stopped = false;
  let retries = 0;
  let reconnectTimer: number | null = null;

  const url = path.startsWith('http')
    ? path
    : `${API_BASE_URL}${path.startsWith('/') ? '' : '/'}${path}`;

  async function connect() {
    if (stopped) return;
    onStateChange?.(retries === 0 ? 'connecting' : 'reconnecting');

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          onStateChange?.('error');
          return;
        }
        throw new Error(`SSE HTTP ${response.status}`);
      }

      retries = 0;
      onStateChange?.('open');

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Tracking stream closed');
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(':')) continue;
          let eventName = 'message';
          const dataLines: string[] = [];

          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (dataLines.length > 0) {
            const raw = dataLines.join('\n');
            let parsed: unknown = raw;
            try {
              parsed = JSON.parse(raw);
            } catch {
              // Keep raw text payload when non-JSON
            }
            onEvent(eventName, parsed);
          }
        }
      }
    } catch (err) {
      if (stopped || (err instanceof Error && err.name === 'AbortError')) {
        onStateChange?.('closed');
        return;
      }
      if (retries >= maxRetries) {
        onStateChange?.('error');
        return;
      }
      const delayMs = Math.min(15000, 1000 * Math.pow(2, retries));
      retries += 1;
      reconnectTimer = window.setTimeout(() => {
        void connect();
      }, delayMs);
      return;
    }

    if (!stopped) {
      onStateChange?.('closed');
    }
  }

  void connect();

  return () => {
    stopped = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
    }
    controller.abort();
  };
}
