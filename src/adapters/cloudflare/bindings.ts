import type { SchedulerAdapter, SnapshotCacheAdapter, StorageAdapter, StorageStatement } from "../../core/adapters";

class D1StorageAdapter implements StorageAdapter {
  constructor(private readonly binding: StorageAdapter) {}

  prepare(query: string): StorageStatement {
    return this.binding.prepare(query);
  }

  batch(statements: StorageStatement[]): Promise<unknown> {
    return this.binding.batch(statements);
  }
}

class KvSnapshotCacheAdapter implements SnapshotCacheAdapter {
  constructor(private readonly binding: SnapshotCacheAdapter) {}

  get<T>(key: string, type?: "json" | "text"): Promise<T | null> {
    return this.binding.get<T>(key, type);
  }

  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    return this.binding.put(key, value, options);
  }
}

export function cloudflareAdapters(db: StorageAdapter, cache: SnapshotCacheAdapter) {
  return {
    storage: new D1StorageAdapter(db),
    cache: new KvSnapshotCacheAdapter(cache),
  };
}

export const cloudflareScheduler: SchedulerAdapter = {
  dispatch: (scheduledAt, job) => job(scheduledAt),
};
