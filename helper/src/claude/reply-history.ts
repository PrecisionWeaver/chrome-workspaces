import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { errorMessage } from '../../../shared/protocol/errors';
import { ReplyCounts } from '../../../shared/workspaces/quick-replies';

const NEWLINE = 0x0a;

/** What is usually said next, learned from the prompt history claude keeps. Only read, and only what was added since the last look. */
export class ReplyHistory {
  private counts = new ReplyCounts();
  /** When each session's newest prompt was sent, in epoch ms. */
  private readonly sentAt = new Map<string, number>();
  private offset = 0;
  private complained = false;

  constructor(
    private readonly file: string,
    private readonly log: (line: string) => void,
  ) {}

  /** What is likely said next in a claude session, likeliest first. `said` gives claude's newest message since a time (ISO 8601), if there is one. */
  after(sessionId: string, said: (since: string) => string | null = () => null): string[] {
    this.catchUp();
    const at = this.sentAt.get(sessionId);
    return this.counts.after(sessionId, (at !== undefined && said(new Date(at).toISOString())) || '');
  }

  /** The person's own way of saying what `said` takes; null when they have none. */
  wording(said: RegExp): string | null {
    this.catchUp();
    return this.counts.wording(said);
  }

  /** The newest prompt of a claude session, by `replyKey`, and when it was sent (epoch ms). */
  newest(sessionId: string): { key: string; at: number } | null {
    this.catchUp();
    const key = this.counts.newest(sessionId);
    const at = this.sentAt.get(sessionId);
    return key === null || at === undefined ? null : { key, at };
  }

  private catchUp(): void {
    let fd: number | undefined;
    try {
      fd = openSync(this.file, 'r');
      const { size } = fstatSync(fd);
      // Shorter than what was read: it was replaced or cleared, so it is read afresh.
      if (size < this.offset) {
        this.counts = new ReplyCounts();
        this.offset = 0;
      }
      if (size === this.offset) return;
      const buffer = Buffer.alloc(size - this.offset);
      const read = readSync(fd, buffer, 0, buffer.length, this.offset);
      // A line still being written is left for the next look.
      const end = buffer.subarray(0, read).lastIndexOf(NEWLINE) + 1;
      if (end === 0) return;
      this.offset += end;
      this.take(buffer.toString('utf8', 0, end).split('\n'));
    } catch (error) {
      // No history yet is nothing to report.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.complain(errorMessage(error));
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  private take(lines: string[]): void {
    let usable = 0;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as { display?: unknown; sessionId?: unknown; timestamp?: unknown } | null;
        if (typeof entry?.display !== 'string' || typeof entry.sessionId !== 'string') continue;
        this.counts.add(entry.sessionId, entry.display);
        if (Number.isSafeInteger(entry.timestamp)) this.sentAt.set(entry.sessionId, entry.timestamp as number);
        usable++;
      } catch {
        // A bad line, or the empty one after the last newline.
      }
    }
    if (usable === 0) this.complain('no prompt in it could be read');
  }

  /** Said once: it is looked at after every turn. */
  private complain(reason: string): void {
    if (this.complained) return;
    this.complained = true;
    this.log(`quick replies: could not learn from ${this.file}: ${reason}`);
  }
}
