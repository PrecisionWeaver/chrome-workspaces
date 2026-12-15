import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { errorMessage } from '../../../shared/protocol/errors';
import { addRecord, isLoopRunRecord, type LoopHistory, type LoopRunRecord, RUNS_KEPT_PER_LOOP } from '../../../shared/workspaces/loop-history';

/** The runs that have ended, the newest few per loop, kept across restarts for the Loops view. */
export class LoopHistoryStore {
  private history: LoopHistory;

  constructor(
    private readonly file: string,
    private readonly log: (line: string) => void = () => {},
  ) {
    this.history = this.load();
  }

  add(record: LoopRunRecord): void {
    this.history = addRecord(this.history, record);
    this.save();
  }

  all(): LoopHistory {
    return this.history;
  }

  private load(): LoopHistory {
    if (!existsSync(this.file)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      if (typeof parsed !== 'object' || parsed === null) return {};
      return Object.fromEntries(
        Object.entries(parsed).flatMap(([key, runs]) =>
          Array.isArray(runs) ? [[key.toLowerCase(), runs.filter(isLoopRunRecord).slice(0, RUNS_KEPT_PER_LOOP)]] : [],
        ),
      );
    } catch (error) {
      this.log(`could not read ${this.file}: ${errorMessage(error)}`);
      return {};
    }
  }

  private save(): void {
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.history, null, 2), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (error) {
      // History is for looking back; a run is not held up by failing to keep it.
      this.log(`could not save ${this.file}: ${errorMessage(error)}`);
    }
  }
}
