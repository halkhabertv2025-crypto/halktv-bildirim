import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function loadWorker() {
  const handlers = new Map<string, (event: never) => void>();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const fetcher = vi.fn().mockResolvedValue({ ok: true });
  const self = {
    location: { origin: 'https://www.halktv.com.tr' },
    crypto: { randomUUID: () => 'event-id' },
    registration: { showNotification },
    clients: { matchAll: vi.fn().mockResolvedValue([]), openWindow: vi.fn() },
    addEventListener: (name: string, handler: (event: never) => void) =>
      handlers.set(name, handler),
  };
  const source = readFileSync(resolve(process.cwd(), 'public/push-service-worker.js'), 'utf8');
  vm.runInNewContext(source, {
    self,
    fetch: fetcher,
    URL,
    Date,
    Math,
    JSON,
    Set,
    Promise,
  });
  return { handlers, showNotification, fetcher, self, source };
}

describe('push service worker', () => {
  it('displays current and previous payload versions', async () => {
    const worker = loadWorker();
    for (const payload of [
      {
        v: 1,
        notificationId: 'notification',
        title: 'Title',
        body: 'Body',
        url: 'https://www.halktv.com.tr/news',
        data: { eventToken: 'signed-token' },
      },
      {
        v: 2,
        notificationId: 'notification',
        notification: {
          title: 'Title',
          body: 'Body',
          url: 'https://www.halktv.com.tr/news',
        },
        eventToken: 'signed-token',
      },
    ]) {
      let pending = Promise.resolve();
      worker.handlers.get('push')?.({
        data: { json: () => payload },
        waitUntil: (value: Promise<unknown>) => {
          pending = value.then(() => undefined);
        },
      } as never);
      await pending;
    }
    expect(worker.showNotification).toHaveBeenCalledTimes(2);
    expect(worker.fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects unsafe click URLs and contains no dynamic script execution', async () => {
    const worker = loadWorker();
    let pending = Promise.resolve();
    worker.handlers.get('push')?.({
      data: {
        json: () => ({
          v: 2,
          notificationId: 'notification',
          notification: {
            title: 'Title',
            body: 'Body',
            url: 'https://attacker.example/phishing',
          },
          eventToken: 'signed-token',
        }),
      },
      waitUntil: (value: Promise<unknown>) => {
        pending = value.then(() => undefined);
      },
    } as never);
    await pending;
    const options = worker.showNotification.mock.calls[0]?.[1] as
      { data?: { url?: string } } | undefined;
    expect(options?.data?.url).toBe('https://www.halktv.com.tr');
    expect(worker.source).not.toMatch(/\beval\s*\(|importScripts\s*\(/u);
  });

  it('tracks opened, clicked and dismissed events and focuses a safe destination', async () => {
    const worker = loadWorker();
    const navigate = vi.fn().mockResolvedValue(undefined);
    const focus = vi.fn().mockResolvedValue(undefined);
    worker.self.clients.matchAll.mockResolvedValue([
      { url: 'https://www.halktv.com.tr/current', navigate, focus },
    ] as never);
    const close = vi.fn();
    const data = {
      eventToken: 'signed-token',
      url: 'https://www.halktv.com.tr/news/safe',
    };
    let clickPending = Promise.resolve();
    worker.handlers.get('notificationclick')?.({
      notification: { data, close },
      waitUntil: (value: Promise<unknown>) => {
        clickPending = value.then(() => undefined);
      },
    } as never);
    await clickPending;
    expect(close).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('https://www.halktv.com.tr/news/safe');
    expect(focus).toHaveBeenCalledOnce();
    expect(worker.fetcher).toHaveBeenCalledTimes(2);

    let closePending = Promise.resolve();
    worker.handlers.get('notificationclose')?.({
      notification: { data },
      waitUntil: (value: Promise<unknown>) => {
        closePending = value.then(() => undefined);
      },
    } as never);
    await closePending;
    expect(worker.fetcher).toHaveBeenCalledTimes(3);
  });
});
