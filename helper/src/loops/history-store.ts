import { addRecord, isLoopRunRecord, type LoopHistory, type LoopRunRecord, RUNS_KEPT_PER_LOOP } from '../../../shared/workspaces/loop-history';
import { loadJson, trySaveJson } from '../store/json-file';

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
    const kept = (raw: unknown): LoopHistory =>
      Object.fromEntries(
        Object.entries(raw ?? {}).flatMap(([key, runs]) =>
          Array.isArray(runs) ? [[key.toLowerCase(), runs.filter(isLoopRunRecord).slice(0, RUNS_KEPT_PER_LOOP)]] : [],
        ),
      );
    return loadJson(this.file, {}, kept, this.log);
  }

  private save(): void {
    trySaveJson(this.file, JSON.stringify(this.history, null, 2), this.log);
  }
}
