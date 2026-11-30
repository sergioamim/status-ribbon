import { createHash, randomUUID } from "node:crypto";
import { open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SnapshotCacheAdapter } from "../../core/adapters";

const MAX_IN_MEMORY_SNAPSHOTS = 8;
const MAX_IN_MEMORY_EPHEMERAL_KEYS = 2_048;
const RETAIN_RETIRED_REVISIONS_MS = 3_600_000;
const PREFIX = "status:snapshot:";
const PUBLISHED_POINTER = `${PREFIX}published`;
const LEGACY_POINTER = `${PREFIX}current`;

export class FileSnapshotCache implements SnapshotCacheAdapter {
  private readonly snapshots = new Map<string, string>();
  private readonly ephemeral = new Map<string, { value: string; expiresAt: number }>();
  private writes = Promise.resolve();

  constructor(private readonly directory: string, private readonly now = Date.now) {}

  async get<T>(key: string, type?: "json" | "text"): Promise<T | null> {
    const pending = this.ephemeral.get(key);
    if (pending) {
      if (pending.expiresAt <= this.now()) {
        this.ephemeral.delete(key);
        return null;
      }
      return this.decode<T>(pending.value, type);
    }

    const cached = this.snapshots.get(key);
    if (cached !== undefined) return this.decode<T>(cached, type);
    try {
      const value = await readFile(this.filename(key), "utf8");
      return this.decode<T>(value, type);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    if (options?.expirationTtl !== undefined) {
      const now = this.now();
      for (const [entry, cached] of this.ephemeral) {
        if (cached.expiresAt <= now) this.ephemeral.delete(entry);
      }
      if (!this.ephemeral.has(key) && this.ephemeral.size >= MAX_IN_MEMORY_EPHEMERAL_KEYS) {
        const oldest = this.ephemeral.keys().next().value;
        if (oldest !== undefined) this.ephemeral.delete(oldest);
      }
      this.ephemeral.set(key, { value, expiresAt: now + options.expirationTtl * 1_000 });
      return;
    }

    const write = this.writes.then(() => this.writeSnapshot(key, value));
    this.writes = write.catch(() => {});
    await write;
  }

  private decode<T>(value: string, type?: "json" | "text"): T | null {
    if (type !== "json") return value as T;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }

  private filename(key: string): string {
    const target = createHash("sha256").update(key).digest("hex");
    const revision = key.startsWith(PREFIX) && key !== PUBLISHED_POINTER && key !== LEGACY_POINTER ? "revision." : "";
    return join(this.directory, `snapshot.${revision}${target}.json`);
  }

  private async writeSnapshot(key: string, value: string): Promise<void> {
    const temporary = join(this.directory, `snapshot.tmp.${randomUUID()}.json`);
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(value, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, this.filename(key));
      const directory = await open(this.directory, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } finally {
      await rm(temporary, { force: true });
    }

    this.snapshots.delete(key);
    this.snapshots.set(key, value);
    if (this.snapshots.size > MAX_IN_MEMORY_SNAPSHOTS) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest !== undefined) this.snapshots.delete(oldest);
    }
    if (key === PUBLISHED_POINTER) {
      try {
        await this.pruneRetiredRevisions(value);
      } catch {
        console.error("Unable to prune retired VPS status snapshots");
      }
    }
  }

  private async pruneRetiredRevisions(value: string): Promise<void> {
    const pointer = this.decode<{ head?: unknown; previous?: unknown }>(value, "json");
    if (typeof pointer?.head !== "string" || (pointer.previous !== null && typeof pointer.previous !== "string")) return;
    const legacy = await this.get<string>(LEGACY_POINTER, "text");
    const retained = new Set([pointer.head, pointer.previous, legacy].filter((version) => version !== null)
      .map((version) => this.filename(`${PREFIX}${version}`)));
    const threshold = this.now() - RETAIN_RETIRED_REVISIONS_MS;
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^snapshot\.revision\.[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const filename = join(this.directory, entry.name);
      if (!retained.has(filename) && (await stat(filename)).mtimeMs < threshold) await rm(filename, { force: true });
    }
  }
}
