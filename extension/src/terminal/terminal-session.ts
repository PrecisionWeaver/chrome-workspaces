import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import type { ClientMessage, ServerMessage } from '../../../shared/protocol/protocol';
import { getHelper, openSocket } from '../app/helper-client';
import { terminalTheme } from './terminal-theme';
import { openLink } from '../ui/open-link';

export interface SessionTerminal {
  readonly term: Terminal;
  /** Opens the terminal in `parent` and switches to the GPU renderer where there is one. */
  open(parent: HTMLElement): void;
  /**
   * Fits the terminal to its container and tells the session its new size. `repaint` also has the session's program
   * draw its whole screen again, for a view that has just attached and been replayed its scrollback.
   */
  refit(repaint?: boolean): void;
  /** Writes an `output` message from the session. */
  output(message: Extract<ServerMessage, { type: 'output' }>): void;
}

/**
 * The xterm every view uses (the panel, the tool view, a pop-out): fitted, with links opening in a tab, and typing
 * sent to `send` as input. A side panel cannot window.open, so links go to a tab of their own.
 */
const MAX_WEBGL_RETRIES = 3;
const WEBGL_RETRY_MS = 1000;
/** How long a context has to last for its loss to be a new trouble rather than the last one going on. */
const WEBGL_STEADY_MS = 60_000;

export function createSessionTerminal(send: (message: ClientMessage) => void): SessionTerminal {
  // allowProposedApi: the Unicode 11 addon reads term.unicode, which xterm treats as proposed API and throws on otherwise.
  const term = new Terminal({
    fontFamily: 'Menlo, monospace',
    fontSize: 12,
    cursorBlink: true,
    allowProposedApi: true,
    theme: terminalTheme('dark'),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_event, uri) => openLink(uri)));
  // Emoji and CJK take two cells; without Unicode 11 widths Claude's boxes and spinners drift out of line.
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  // Replayed scrollback can hold terminal queries (device attributes, say); xterm answers them through onData,
  // and the shell would read each answer as typed text. Whatever xterm emits while a replay is parsed is dropped.
  // A count, not a flag: switching workspaces mid-replay queues a second one, and the first finishing must not end it.
  let replaying = 0;
  term.onData((data) => {
    if (replaying === 0) send({ type: 'input', data });
  });
  // Chrome reclaims a WebGL context when the panel is hidden or the GPU resets (it logs "CONTEXT_LOST_WEBGL"). The dead renderer is
  // disposed, which leaves xterm's DOM renderer, and a fresh one is tried after a pause. A few tries, so a GPU that keeps
  // failing does not loop; after that the DOM renderer stays.
  let webglLosses = 0;
  const attachWebgl = () => {
    try {
      const webgl = new WebglAddon();
      const since = Date.now();
      webgl.onContextLoss(() => {
        webgl.dispose();
        // A panel left open for days loses one now and then; only losses in quick succession count up to giving up.
        if (Date.now() - since > WEBGL_STEADY_MS) webglLosses = 0;
        if (++webglLosses <= MAX_WEBGL_RETRIES) setTimeout(attachWebgl, WEBGL_RETRY_MS);
      });
      term.loadAddon(webgl);
    } catch {
      /* no WebGL here */
    }
  };
  return {
    term,
    open(parent) {
      term.open(parent);
      attachWebgl();
    },
    refit(repaint = false) {
      fit.fit();
      // The replay on attach is raw output, and a TUI like Claude's redraws its foot by moving the cursor relative to what
      // it last drew, so the replayed screen can be left in pieces. A program redraws in full only when its size changes,
      // and a resize to the size it already has is not passed on, so it is sent one row short first.
      if (repaint && term.rows > 1) send({ type: 'resize', cols: term.cols, rows: term.rows - 1 });
      send({ type: 'resize', cols: term.cols, rows: term.rows });
    },
    output(message) {
      if (!message.replay) term.write(message.data);
      else {
        replaying++;
        term.write(message.data, () => replaying--);
      }
    },
  };
}

/**
 * xterm sends the same \r for Enter and Shift+Enter; Claude reads ESC + \r as a newline, as iTerm can be set to send.
 * Returns whether xterm should go on to handle the key.
 */
export function shiftEnterNewline(event: KeyboardEvent, send: (message: ClientMessage) => void): boolean {
  if (event.key !== 'Enter' || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return true;
  if (event.type === 'keydown') send({ type: 'input', data: '\x1b\r' });
  return false;
}

export interface SessionHandlers {
  /** Checked once the helper's address is known: false when the view has moved on to something else. */
  isCurrent?(): boolean;
  onOpen(): void;
  /** Every message but `output`, which is written to the terminal. */
  onMessage(message: Exclude<ServerMessage, { type: 'output' }>): void;
  /** The connection dropped (not closed by `close()`). */
  onDisconnect(): void;
  /** The helper's address could not be fetched. */
  onUnreachable(): void;
}

export interface SessionLink {
  /** Returns false when the session is not connected. */
  send(message: ClientMessage): boolean;
  close(): void;
}

/** Attaches to a helper session and feeds its output to `terminal`. The link is usable at once; it connects when the helper's address arrives. */
export function connectSession(session: string, terminal: SessionTerminal, handlers: SessionHandlers): SessionLink {
  let socket: WebSocket | null = null;
  let closed = false;
  getHelper().then(
    (helper) => {
      if (closed || handlers.isCurrent?.() === false) return;
      const ws = openSocket(helper, `/attach?session=${session}`);
      socket = ws;
      ws.onopen = () => handlers.onOpen();
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data as string) as ServerMessage;
        if (message.type === 'output') terminal.output(message);
        else handlers.onMessage(message);
      };
      ws.onclose = () => {
        if (closed) return;
        socket = null;
        handlers.onDisconnect();
      };
    },
    () => {
      if (!closed) handlers.onUnreachable();
    },
  );
  return {
    send(message) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    },
    close() {
      closed = true;
      socket?.close();
      socket = null;
    },
  };
}
