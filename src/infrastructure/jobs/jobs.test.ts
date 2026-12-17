import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger/logger.js';
import { defineJob, drainInlineJobs, registeredJobs } from './jobs.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

let n = 0;
const unique = () => `test.job-${(++n).toString()}`;

describe('inline jobs', () => {
  it('runs the handler in the background (dispatch does not wait for it)', async () => {
    let release!: () => void;
    const handler = vi.fn(() => new Promise<void>((r) => (release = r)));
    const job = defineJob<{ id: number }>(unique(), handler);
    await job.dispatch({ id: 1 });
    expect(handler).toHaveBeenCalledWith({ id: 1 });
    release();
    await drainInlineJobs();
  });

  it('retries with exponential backoff, then succeeds', async () => {
    vi.useFakeTimers();
    const handler = vi
      .fn<(d: object) => Promise<void>>()
      .mockRejectedValueOnce(new Error('smtp down'))
      .mockRejectedValueOnce(new Error('smtp down'))
      .mockResolvedValue();
    const job = defineJob(unique(), handler, { retryLimit: 3, retryDelayMs: 1000 });
    await job.dispatch({});
    await vi.advanceTimersByTimeAsync(999);
    expect(handler).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // 1st retry after 1s
    expect(handler).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(handler).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); // 2nd retry after 2s more
    expect(handler).toHaveBeenCalledTimes(3);
    await drainInlineJobs();
  });

  it('gives up after retryLimit and logs without the payload', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const handler = vi.fn(() => Promise.reject(new Error('boom')));
    const name = unique();
    await defineJob(name, handler, { retryLimit: 1, retryDelayMs: 10 }).dispatch({
      password: 'secret',
    });
    await vi.advanceTimersByTimeAsync(10);
    await drainInlineJobs();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
    const [fields] = error.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(fields).toMatchObject({ job: name, attempt: 2, maxAttempts: 2 });
    expect(JSON.stringify(fields)).not.toContain('secret');
  });

  it('rejects duplicate job names and lists registered jobs', () => {
    const name = unique();
    defineJob(name, () => Promise.resolve());
    expect(() => defineJob(name, () => Promise.resolve())).toThrow(/already defined/);
    expect(registeredJobs().jobs).toContain(name);
  });
});
