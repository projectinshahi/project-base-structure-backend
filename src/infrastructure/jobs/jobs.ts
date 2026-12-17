import { config } from '../../config/index.js';
import { logger } from '../logger/logger.js';

/**
 * Background jobs with two interchangeable drivers (JOBS_DRIVER):
 *  - inline (default): runs in this process right after the request, with retries and
 *    exponential backoff. Zero setup; jobs pending at shutdown are given a short grace
 *    period, then lost (use pgboss when that matters).
 *  - pgboss: durable PostgreSQL queue (pg-boss, lazy-loaded) on DIRECT_URL — survives restarts,
 *    retries with backoff, failed jobs kept for inspection.
 *
 * @example
 *   export const welcomeJob = defineJob<{ userId: string }>('users.welcome', async ({ userId }) => {…});
 *   await welcomeJob.dispatch({ userId });                       // queued (durable with pgboss)
 *   await sendMailJob.dispatch(message, { inline: true });       // never persisted (contains secrets)
 *
 *   defineSchedule('auth.cleanup', { cron: '15 * * * *', intervalMs: 3_600_000 }, cleanupTokens);
 *
 * Failures are logged with the job name/id/attempt — NEVER the payload (it may contain PII).
 */

export interface JobOptions {
  retryLimit?: number;
  /** First retry delay; doubles on each attempt. */
  retryDelayMs?: number;
}

export interface DispatchOptions {
  /** Run in-process even with pgboss, so the payload is never written to the database. */
  inline?: boolean;
}

export interface JobDefinition<T extends object> {
  readonly name: string;
  dispatch(data: T, options?: DispatchOptions): Promise<void>;
  /** Runs the handler directly (tests, scripts). */
  run(data: T): Promise<void>;
}

interface RegisteredJob {
  name: string;
  handler: (data: object) => Promise<void>;
  retryLimit: number;
  retryDelayMs: number;
}

interface Schedule {
  name: string;
  cron: string;
  intervalMs: number;
  handler: () => Promise<void>;
}

const jobs = new Map<string, RegisteredJob>();
const schedules = new Map<string, Schedule>();
const pending = new Set<Promise<void>>();
const timers: NodeJS.Timeout[] = [];

interface Boss {
  send(name: string, data: object, options: object): Promise<string | null>;
  stop(options?: object): Promise<void>;
}
let boss: Boss | undefined;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

/** Inline execution with retries + exponential backoff. Never throws. */
async function runWithRetries(job: RegisteredJob, data: object, id: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await job.handler(data);
      return;
    } catch (err) {
      const final = attempt >= job.retryLimit;
      logger[final ? 'error' : 'warn'](
        { err, job: job.name, jobId: id, attempt: attempt + 1, maxAttempts: job.retryLimit + 1 },
        final ? 'Job failed permanently' : 'Job failed; retrying',
      );
      if (final) return;
      await sleep(job.retryDelayMs * 2 ** attempt);
    }
  }
}

let counter = 0;
function runInline(job: RegisteredJob, data: object) {
  const id = `inline-${(++counter).toString()}`;
  const promise = runWithRetries(job, data, id).finally(() => pending.delete(promise));
  pending.add(promise);
}

export function defineJob<T extends object>(
  name: string,
  handler: (data: T) => Promise<void>,
  options: JobOptions = {},
): JobDefinition<T> {
  if (jobs.has(name)) throw new Error(`Job "${name}" is already defined`);
  const job: RegisteredJob = {
    name,
    handler: handler as (data: object) => Promise<void>,
    retryLimit: options.retryLimit ?? config.jobs.retryLimit,
    retryDelayMs: options.retryDelayMs ?? config.jobs.retryDelayMs,
  };
  jobs.set(name, job);
  return {
    name,
    run: handler,
    async dispatch(data, dispatchOptions = {}) {
      if (boss && !dispatchOptions.inline) {
        await boss.send(name, data, {
          retryLimit: job.retryLimit,
          retryDelay: Math.max(1, Math.round(job.retryDelayMs / 1000)),
          retryBackoff: true,
        });
        return;
      }
      runInline(job, data);
    },
  };
}

/** A recurring maintenance task: cron for pgboss, fixed interval for inline. */
export function defineSchedule(
  name: string,
  when: { cron: string; intervalMs: number },
  handler: () => Promise<void>,
) {
  schedules.set(name, { name, ...when, handler });
}

/** Registered job/schedule names (diagnostics, tests). */
export function registeredJobs() {
  return { jobs: [...jobs.keys()].sort(), schedules: [...schedules.keys()].sort() };
}

/** Starts workers/schedulers. Call once from the server entry point (not in tests). */
export async function startJobs(): Promise<void> {
  if (config.jobs.driver === 'pgboss') {
    const { PgBoss } = await import('pg-boss');
    const instance = new PgBoss({
      connectionString: config.jobs.databaseUrl,
      application_name: 'jobs',
    });
    instance.on('error', (err) => {
      logger.error({ err }, 'pg-boss error');
    });
    await instance.start();
    for (const job of jobs.values()) {
      await instance.createQueue(job.name, {
        retryLimit: job.retryLimit,
        retryDelay: Math.max(1, Math.round(job.retryDelayMs / 1000)),
        retryBackoff: true,
      });
      await instance.work<object>(job.name, async ([item]) => {
        if (item) await job.handler(item.data);
      });
    }
    if (config.jobs.schedulerEnabled) {
      for (const s of schedules.values()) {
        await instance.createQueue(s.name, { retryLimit: 0 });
        await instance.schedule(s.name, s.cron);
        await instance.work(s.name, async () => {
          await s.handler();
        });
      }
    }
    boss = instance;
    logger.info({ jobs: jobs.size, schedules: schedules.size }, 'Jobs started (pg-boss)');
    return;
  }

  if (config.jobs.schedulerEnabled) {
    for (const s of schedules.values()) {
      const tick = () => {
        s.handler().catch((err: unknown) => {
          logger.error({ err, schedule: s.name }, 'Scheduled job failed');
        });
      };
      timers.push(setInterval(tick, s.intervalMs).unref());
      timers.push(setTimeout(tick, 30_000).unref()); // first run shortly after boot
    }
  }
  logger.info({ jobs: jobs.size, schedules: schedules.size }, 'Jobs started (inline)');
}

/** Stops schedulers/workers and waits briefly for in-flight inline jobs. */
export async function stopJobs(timeoutMs = 5_000): Promise<void> {
  timers.splice(0).forEach(clearTimeout);
  if (boss) {
    await boss.stop({ graceful: true, timeout: timeoutMs });
    boss = undefined;
  }
  await Promise.race([Promise.allSettled([...pending]), sleep(timeoutMs)]);
}

/** Resolves when all in-flight inline jobs settled (tests). */
export async function drainInlineJobs(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}
