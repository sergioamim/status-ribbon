export interface StorageStatement {
  bind(...values: unknown[]): StorageStatement;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

export interface StorageAdapter {
  prepare(query: string): StorageStatement;
  /** Execute the statements in order as a single transaction. */
  batch(statements: StorageStatement[]): Promise<unknown>;
}

export interface SnapshotCacheAdapter {
  get<T>(key: string, type?: "json" | "text"): Promise<T | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export type ScheduledJob = (scheduledAt: number) => Promise<void>;

export interface SchedulerAdapter {
  dispatch(scheduledAt: number, job: ScheduledJob): Promise<void>;
}
