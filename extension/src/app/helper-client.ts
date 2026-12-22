import {
  NATIVE_HOST_NAME,
  PROTOCOL,
  TOKEN_PROTOCOL_PREFIX,
  type ControlToClient,
  type ControlToHelper,
  type NativeFailureReply,
  type NativeHostReply,
  type NativeStartReply,
} from '../../../shared/protocol/protocol';
import { errorMessage } from '../../../shared/protocol/errors';

export interface HelperAddress {
  token: string;
  port: number;
}

export async function getHelper(): Promise<HelperAddress> {
  const reply = (await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: 'hello' })) as NativeHostReply;
  if (!reply.ok) throw new Error(reply.error);
  return { token: reply.token, port: reply.port };
}

/** Whether Chrome could not find (or may not use) the native host, which only `npm run install-app` puts in place. */
export function isHostMissing(error: unknown): boolean {
  return /native messaging host (not found|is forbidden)/i.test(errorMessage(error));
}

/** Asks the native host to load the launchd agent; the control connection's retries find the helper once it listens. */
export async function startHelper(): Promise<void> {
  const reply = (await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: 'start' })) as NativeStartReply;
  if (!reply.ok) throw new Error(reply.error);
}

/** The error the helper last ended on, or null when it was stopped, is up, or there is no telling. */
export async function helperFailure(): Promise<NativeFailureReply['failure']> {
  try {
    const reply = (await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, { type: 'failure' })) as Partial<NativeFailureReply>;
    return reply.failure ?? null;
  } catch {
    return null;
  }
}

export function openSocket({ token, port }: HelperAddress, path: string): WebSocket {
  return new WebSocket(`ws://127.0.0.1:${port}${path}`, [PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${token}`]);
}

export interface ControlConnection {
  /** Returns false when the helper is not connected (a connection that holds sends it on the next open). */
  send(message: ControlToHelper): boolean;
  readonly connected: boolean;
  /** Tries again now, and soon after if that fails, instead of waiting out a long outage's backoff. */
  reconnect(): void;
}

/**
 * Holds a `/control` connection open, reconnecting with backoff. The periodic ping also keeps
 * an MV3 service worker alive while connected, so it can act on requests from local tools.
 */
export function connectControl(
  onMessage: (message: ControlToClient) => void,
  onConnectedChange?: (connected: boolean) => void,
  /**
   * `holdMs` keeps what is sent while closed and sends it on the next open, if no older than that. The service worker
   * asks for it: an event that wakes it (a window closed, a Send to workspace click) arrives before its socket is up.
   */
  { holdMs = 0 }: { holdMs?: number } = {},
): ControlConnection {
  let socket: WebSocket | null = null;
  let delay = 1000;
  let ping: ReturnType<typeof setInterval> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let held: { message: ControlToHelper; at: number }[] = [];

  const setConnected = (value: boolean) => onConnectedChange?.(value);

  async function connect(): Promise<void> {
    retryTimer = undefined;
    try {
      const ws = openSocket(await getHelper(), '/control');
      socket = ws;
      ws.onopen = () => {
        delay = 1000;
        const fresh = held.filter((entry) => Date.now() - entry.at <= holdMs);
        held = [];
        for (const { message } of fresh) ws.send(JSON.stringify(message));
        ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'ping' } satisfies ControlToHelper)), 20_000);
        setConnected(true);
      };
      ws.onmessage = (event) => onMessage(JSON.parse(event.data as string) as ControlToClient);
      ws.onclose = () => {
        clearInterval(ping);
        if (socket === ws) socket = null;
        setConnected(false);
        retry();
      };
    } catch {
      setConnected(false);
      retry();
    }
  }

  function retry(): void {
    retryTimer = setTimeout(() => void connect(), delay);
    delay = Math.min(delay * 2, 30_000);
  }

  void connect();

  return {
    send(message) {
      if (socket?.readyState !== WebSocket.OPEN) {
        if (holdMs > 0) {
          // A long outage would otherwise grow the list until the next open.
          held = [...held.filter((entry) => Date.now() - entry.at <= holdMs), { message, at: Date.now() }];
        }
        return false;
      }
      socket.send(JSON.stringify(message));
      return true;
    },
    get connected() {
      return socket?.readyState === WebSocket.OPEN;
    },
    reconnect() {
      // With no timer waiting, an attempt is already under way.
      if (retryTimer === undefined) return;
      clearTimeout(retryTimer);
      delay = 1000;
      void connect();
    },
  };
}
