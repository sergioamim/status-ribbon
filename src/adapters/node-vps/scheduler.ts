import type { ScheduledJob, SchedulerAdapter } from "../../core/adapters";

export class SingleFlightScheduler implements SchedulerAdapter {
  private active?: Promise<void>;
  private interval?: ReturnType<typeof setInterval>;

  dispatch(scheduledAt: number, job: ScheduledJob): Promise<void> {
    if (this.active) return this.active;
    const run = Promise.resolve().then(() => job(scheduledAt));
    this.active = run.finally(() => { this.active = undefined; });
    return this.active;
  }

  start(periodMs: number, job: ScheduledJob, onFailure: (error: unknown) => void): void {
    if (this.interval) return;
    this.interval = setInterval(() => {
      void this.dispatch(Date.now(), job).catch(onFailure);
    }, periodMs);
    this.interval.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.interval);
    this.interval = undefined;
    await this.active?.catch(() => {});
  }
}
