import { describe, it, expect, vi } from 'vitest';
import { ApprovalValidationError } from '../../../src/errors.js';
import {
  OutboxNotificationAdapter,
  InMemoryOutboxStore,
  CompositeNotificationAdapter,
  TemplatedNotificationAdapter,
  type IOutboxStore,
  type OutboxRecord,
} from '../../../src/plugins/notify/index.js';
import type {
  INotificationAdapter,
  NotificationEvent,
} from '../../../src/adapters/INotificationAdapter.js';
import { ManualClock, spyLogger } from './_helpers.js';

function makeEvent(over: Partial<NotificationEvent> = {}): NotificationEvent {
  return {
    type: 'approval:approved',
    instanceId: 'inst-1',
    documentId: 'doc-1',
    documentType: 'invoice',
    timestamp: new Date('2026-06-26T10:00:00.000Z'),
    recipients: ['user-1'],
    templateName: 'tpl',
    tenantId: 'tenant-1',
    payload: {
      instanceId: 'inst-1',
      documentId: 'doc-1',
      documentType: 'invoice',
      timestamp: new Date('2026-06-26T10:00:00.000Z'),
      approverId: 'mgr-1',
      level: 2,
      isFinal: false,
      comment: 'looks good',
    } as NotificationEvent['payload'],
    ...over,
  };
}

/** Logger whose every method throws, to prove containment. */
function throwingLogger(): ReturnType<typeof spyLogger> {
  const logger = spyLogger();
  for (const method of [logger.info, logger.warn, logger.error, logger.debug]) {
    method.mockImplementation(() => {
      throw new Error('logger boom');
    });
  }
  return logger;
}

describe('InMemoryOutboxStore', () => {
  function rec(over: Partial<OutboxRecord> = {}): OutboxRecord {
    return {
      id: 'r1',
      partitionKey: 'tenant-1:inst-1',
      tenantId: 'tenant-1',
      event: makeEvent(),
      status: 'pending',
      attempts: 0,
      nextAttemptAt: 0,
      enqueuedAt: 0,
      ...over,
    };
  }

  it('enqueue + due filters by status pending and nextAttemptAt <= now', async () => {
    const store = new InMemoryOutboxStore();
    await store.enqueue(rec({ id: 'a', nextAttemptAt: 100 }));
    await store.enqueue(rec({ id: 'b', nextAttemptAt: 50 }));
    expect((await store.due(60)).map((r) => r.id)).toEqual(['b']);
    expect((await store.due(200)).map((r) => r.id).sort()).toEqual(['a', 'b']);
  });

  it('due() includes a record whose nextAttemptAt exactly equals now', async () => {
    const store = new InMemoryOutboxStore();
    await store.enqueue(rec({ id: 'a', nextAttemptAt: 100 }));
    expect((await store.due(100)).map((r) => r.id)).toEqual(['a']);
  });

  it('due() sorts by enqueuedAt then id (FIFO best-effort)', async () => {
    const store = new InMemoryOutboxStore();
    await store.enqueue(rec({ id: 'z', enqueuedAt: 1 }));
    await store.enqueue(rec({ id: 'a', enqueuedAt: 1 }));
    await store.enqueue(rec({ id: 'm', enqueuedAt: 0 }));
    expect((await store.due(100)).map((r) => r.id)).toEqual(['m', 'a', 'z']);
  });

  it('dead records are excluded from due/pending and shown in deadLettered', async () => {
    const store = new InMemoryOutboxStore();
    await store.enqueue(rec({ id: 'd', status: 'dead' }));
    expect(await store.due(100)).toEqual([]);
    expect(await store.pending()).toEqual([]);
    expect((await store.deadLettered()).map((r) => r.id)).toEqual(['d']);
  });

  it('enqueue with a repeat id overwrites rather than appending', async () => {
    const store = new InMemoryOutboxStore();
    await store.enqueue(rec({ id: 'a', attempts: 0 }));
    await store.enqueue(rec({ id: 'a', attempts: 3 }));
    expect(store.size).toBe(1);
    expect((await store.pending()).map((r) => r.attempts)).toEqual([3]);
  });

  it('remove deletes a record; size getter reflects total', async () => {
    const store = new InMemoryOutboxStore();
    await store.enqueue(rec({ id: 'a' }));
    await store.enqueue(rec({ id: 'b' }));
    expect(store.size).toBe(2);
    await store.remove('a');
    expect(store.size).toBe(1);
  });

  it('update does not resurrect a removed record', async () => {
    const store = new InMemoryOutboxStore();
    await store.enqueue(rec({ id: 'a' }));
    await store.remove('a');
    await store.update(rec({ id: 'a' }));
    expect(store.size).toBe(0);
  });
});

describe('OutboxNotificationAdapter — notify/enqueue', () => {
  it.each([
    ['missing', undefined, 'undefined'],
    ['a string', 'smtp', 'smtp'],
    ['null', null, 'null'],
    ['an object', {}, '[object Object]'],
  ])('rejects a transport that is %s, naming the value', (_label, transport, shown) => {
    // Simulates a JS caller bypassing the type checker.
    const build = (): OutboxNotificationAdapter =>
      new OutboxNotificationAdapter({ transport: transport as unknown as () => void });

    expect(build).toThrow(ApprovalValidationError);
    expect(build).toThrow(`OutboxNotificationAdapter: transport must be a function, got ${shown}.`);
  });

  it('notify enqueues and never throws; record preserves tenantId + partitionKey', async () => {
    const clock = new ManualClock(1234);
    const store = new InMemoryOutboxStore();
    const adapter = new OutboxNotificationAdapter({ transport: () => {}, store, clock });
    await adapter.notify(makeEvent({ tenantId: 'T', instanceId: 'I' }));
    const pending = await adapter.pending();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.tenantId).toBe('T');
    expect(pending[0]!.partitionKey).toBe('T:I');
    expect(pending[0]!.enqueuedAt).toBe(1234);
    expect(pending[0]!.nextAttemptAt).toBe(1234);
  });

  it('uses a caller-supplied idGenerator instead of the default counter', async () => {
    const store = new InMemoryOutboxStore();
    const adapter = new OutboxNotificationAdapter({
      transport: () => {},
      store,
      idGenerator: () => 'fixed-id',
    });
    await adapter.notify(makeEvent());
    const pending = await adapter.pending();
    expect(pending[0]!.id).toBe('fixed-id');
  });

  it('the default idGenerator disambiguates two records enqueued at the same clock time', async () => {
    const clock = new ManualClock(1234);
    const store = new InMemoryOutboxStore();
    const adapter = new OutboxNotificationAdapter({ transport: () => {}, store, clock });
    await adapter.notify(makeEvent());
    await adapter.notify(makeEvent());
    const pending = await adapter.pending();
    expect(pending).toHaveLength(2);
    expect(pending[0]!.id).not.toBe(pending[1]!.id);
  });

  it('enqueue failure is caught, logged, and swallowed', async () => {
    const logger = spyLogger();
    const store: IOutboxStore = {
      enqueue: async () => {
        throw new Error('store down');
      },
      due: async () => [],
      update: async () => {},
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({ transport: () => {}, store, logger });
    await expect(adapter.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('enqueue failure is swallowed even when the logger throws while reporting it', async () => {
    const logger = throwingLogger();
    const store: IOutboxStore = {
      enqueue: async () => {
        throw new Error('store down');
      },
      due: async () => [],
      update: async () => {},
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({ transport: () => {}, store, logger });
    await expect(adapter.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
  });
});

describe('OutboxNotificationAdapter — drain & delivery', () => {
  it('drain delivers a due record exactly once and removes it', async () => {
    const clock = new ManualClock(0);
    const transport = vi.fn(async () => {});
    const adapter = new OutboxNotificationAdapter({ transport, clock });
    await adapter.notify(makeEvent());
    const delivered = await adapter.drain();
    expect(delivered).toBe(1);
    expect(transport).toHaveBeenCalledOnce();
    expect(await adapter.pending()).toHaveLength(0);
    // Second drain delivers nothing (removed).
    expect(await adapter.drain()).toBe(0);
    expect(transport).toHaveBeenCalledOnce();
  });

  it('retries with deterministic exponential backoff from the injected clock', async () => {
    const clock = new ManualClock(0);
    let calls = 0;
    const transport = vi.fn(async () => {
      calls++;
      if (calls < 3) throw new Error('transient');
    });
    const adapter = new OutboxNotificationAdapter({
      transport,
      clock,
      maxAttempts: 5,
      baseDelayMs: 1000,
      backoffFactor: 2,
    });
    await adapter.notify(makeEvent());

    // Attempt 1 (fails) -> next at 0 + 1000.
    expect(await adapter.drain()).toBe(0);
    expect((await adapter.pending())[0]!.nextAttemptAt).toBe(1000);

    // Not yet due.
    expect(await adapter.drain()).toBe(0);
    expect(transport).toHaveBeenCalledTimes(1);

    // Advance to 1000 -> attempt 2 (fails) -> next at 1000 + 2000 = 3000.
    clock.set(1000);
    expect(await adapter.drain()).toBe(0);
    expect((await adapter.pending())[0]!.nextAttemptAt).toBe(3000);

    // Advance to 3000 -> attempt 3 succeeds.
    clock.set(3000);
    expect(await adapter.drain()).toBe(1);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(await adapter.pending()).toHaveLength(0);
  });

  it('transport that fails N-1 times then succeeds delivers exactly once', async () => {
    const clock = new ManualClock(0);
    let calls = 0;
    const transport = vi.fn(async () => {
      calls++;
      if (calls < 4) throw new Error('fail');
    });
    const adapter = new OutboxNotificationAdapter({
      transport,
      clock,
      maxAttempts: 5,
      baseDelayMs: 10,
      backoffFactor: 1,
    });
    await adapter.notify(makeEvent());
    // backoffFactor 1 => every retry waits 10ms.
    for (let t = 0; t <= 40; t += 10) {
      clock.set(t);
      await adapter.drain();
    }
    expect(transport).toHaveBeenCalledTimes(4);
    expect(await adapter.pending()).toHaveLength(0);
    expect(await adapter.deadLettered()).toHaveLength(0);
  });

  it('always-failing transport ends in dead-letter after exactly maxAttempts', async () => {
    const clock = new ManualClock(0);
    const transport = vi.fn(async () => {
      throw new Error('always');
    });
    const adapter = new OutboxNotificationAdapter({
      transport,
      clock,
      maxAttempts: 3,
      baseDelayMs: 10,
      backoffFactor: 1,
    });
    await adapter.notify(makeEvent());
    for (let t = 0; t <= 30; t += 10) {
      clock.set(t);
      await adapter.drain();
    }
    expect(transport).toHaveBeenCalledTimes(3);
    const dead = await adapter.deadLettered();
    expect(dead).toHaveLength(1);
    expect(dead[0]!.attempts).toBe(3);
    expect(dead[0]!.lastError).toBe('always');
    expect(await adapter.pending()).toHaveLength(0);
  });

  it('dead-letters the record even when the logger throws while reporting it', async () => {
    const clock = new ManualClock(0);
    const logger = throwingLogger();
    const transport = vi.fn(async () => {
      throw new Error('always');
    });
    const adapter = new OutboxNotificationAdapter({ transport, clock, maxAttempts: 1, logger });
    await adapter.notify(makeEvent());
    await expect(adapter.drain()).resolves.toBeDefined();
    const dead = await adapter.deadLettered();
    expect(dead).toHaveLength(1);
    expect(dead[0]!.lastError).toBe('always');
    expect(logger.error).toHaveBeenCalled();
  });

  it('maxAttempts = 1 sends straight to dead-letter on a single failure (no retry)', async () => {
    const clock = new ManualClock(0);
    const transport = vi.fn(async () => {
      throw new Error('boom');
    });
    const adapter = new OutboxNotificationAdapter({ transport, clock, maxAttempts: 1 });
    await adapter.notify(makeEvent());
    await adapter.drain();
    expect(transport).toHaveBeenCalledOnce();
    expect(await adapter.deadLettered()).toHaveLength(1);
    expect(await adapter.pending()).toHaveLength(0);
  });

  it('synchronous transport throw is treated as a failed attempt', async () => {
    const clock = new ManualClock(0);
    const transport = vi.fn(() => {
      throw new Error('sync throw');
    });
    const adapter = new OutboxNotificationAdapter({ transport, clock, maxAttempts: 1 });
    await adapter.notify(makeEvent());
    await adapter.drain();
    expect(await adapter.deadLettered()).toHaveLength(1);
  });

  it('does not deliver records whose nextAttemptAt is in the future', async () => {
    const clock = new ManualClock(0);
    let calls = 0;
    const transport = vi.fn(async () => {
      calls++;
      if (calls === 1) throw new Error('fail');
    });
    const adapter = new OutboxNotificationAdapter({
      transport,
      clock,
      maxAttempts: 3,
      baseDelayMs: 1000,
    });
    await adapter.notify(makeEvent());
    await adapter.drain(); // fail -> retry @1000
    // Clock not advanced: nothing delivered prematurely.
    expect(await adapter.drain()).toBe(0);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('a non-Error thrown value is stringified into lastError', async () => {
    const clock = new ManualClock(0);
    const transport = vi.fn(() => {
      throw 'plain string failure';
    });
    const adapter = new OutboxNotificationAdapter({ transport, clock, maxAttempts: 1 });
    await adapter.notify(makeEvent());
    await adapter.drain();
    const dead = await adapter.deadLettered();
    expect(dead[0]!.lastError).toBe('plain string failure');
  });

  it('a due record that is no longer pending (stale row) is skipped, not delivered', async () => {
    const clock = new ManualClock(0);
    const transport = vi.fn(async () => {});
    const staleRecord: OutboxRecord = {
      id: 'r1',
      partitionKey: 'tenant-1:inst-1',
      tenantId: 'tenant-1',
      event: makeEvent(),
      status: 'dead',
      attempts: 5,
      nextAttemptAt: 0,
      enqueuedAt: 0,
    };
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [staleRecord],
      update: async () => {},
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [staleRecord],
    };
    const adapter = new OutboxNotificationAdapter({ transport, clock, store });
    expect(await adapter.drain()).toBe(0);
    expect(transport).not.toHaveBeenCalled();
  });

  it('drain on an empty outbox returns 0 and does not throw', async () => {
    const adapter = new OutboxNotificationAdapter({
      transport: () => {},
      clock: new ManualClock(0),
    });
    expect(await adapter.drain()).toBe(0);
  });

  it('concurrent drains reuse the in-flight promise (no double delivery)', async () => {
    const clock = new ManualClock(0);
    let resolveTransport!: () => void;
    const gate = new Promise<void>((res) => {
      resolveTransport = res;
    });
    const transport = vi.fn(async () => {
      await gate;
    });
    const adapter = new OutboxNotificationAdapter({ transport, clock });
    await adapter.notify(makeEvent());
    const p1 = adapter.drain();
    const p2 = adapter.drain();
    resolveTransport();
    const [d1, d2] = await Promise.all([p1, p2]);
    // Both await the same in-flight run; transport invoked once.
    expect(transport).toHaveBeenCalledOnce();
    expect(d1).toBe(d2);
  });

  it('computeBackoff caps at maxDelayMs and never overflows for very high attempts', async () => {
    const clock = new ManualClock(0);
    const transport = vi.fn(async () => {
      throw new Error('fail');
    });
    const adapter = new OutboxNotificationAdapter({
      transport,
      clock,
      maxAttempts: 20,
      baseDelayMs: 1000,
      backoffFactor: 10,
      maxDelayMs: 60_000,
    });
    await adapter.notify(makeEvent());
    // Drive every attempt; the scheduled delay must always be finite and <= cap.
    for (let i = 0; i < 25; i++) {
      const before = (await adapter.pending())[0];
      if (!before) break;
      clock.set(before.nextAttemptAt);
      await adapter.drain();
      const after = (await adapter.pending())[0];
      if (after) {
        const delay = after.nextAttemptAt - clock.now().getTime();
        expect(Number.isFinite(delay)).toBe(true);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(60_000);
      }
    }
    expect((await adapter.deadLettered()).length).toBe(1);
  });

  it('computeBackoff collapses a non-finite intermediate value to maxDelayMs', async () => {
    const clock = new ManualClock(0);
    const record: OutboxRecord = {
      id: 'r1',
      partitionKey: 'tenant-1:inst-1',
      tenantId: 'tenant-1',
      event: makeEvent(),
      status: 'pending',
      // Already past a normal retry count, but still under maxAttempts, so this
      // attempt takes the retry path where computeBackoff runs.
      attempts: 2000,
      nextAttemptAt: 0,
      enqueuedAt: 0,
    };
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [record],
      update: async () => {},
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({
      transport: async () => {
        throw new Error('fail');
      },
      store,
      clock,
      maxAttempts: 1_000_000,
      maxDelayMs: 12_345,
    });
    // Math.pow(backoffFactor, attempts - 1) overflows to Infinity here, so
    // computeBackoff must collapse it to maxDelayMs rather than Infinity/NaN.
    await adapter.drain();
    expect(record.nextAttemptAt).toBe(12_345);
  });

  it('computeBackoff collapses a finite negative intermediate value to maxDelayMs', async () => {
    const clock = new ManualClock(0);
    const record: OutboxRecord = {
      id: 'r1',
      partitionKey: 'tenant-1:inst-1',
      tenantId: 'tenant-1',
      event: makeEvent(),
      status: 'pending',
      // attemptDelivery increments to 2 before computeBackoff(2) runs, so
      // Math.pow(-3, 1) is negative but still finite — a different guard arm
      // than the Infinity case above.
      attempts: 1,
      nextAttemptAt: 0,
      enqueuedAt: 0,
    };
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [record],
      update: async () => {},
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({
      transport: async () => {
        throw new Error('fail');
      },
      store,
      clock,
      maxAttempts: 5,
      baseDelayMs: 1000,
      backoffFactor: -3,
      maxDelayMs: 12_345,
    });
    await adapter.drain();
    expect(record.nextAttemptAt).toBe(12_345);
  });

  it('store read error during drain is logged, not thrown', async () => {
    const logger = spyLogger();
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => {
        throw new Error('read fail');
      },
      update: async () => {},
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({
      transport: () => {},
      store,
      logger,
      clock: new ManualClock(0),
    });
    expect(await adapter.drain()).toBe(0);
    expect(logger.error).toHaveBeenCalled();
  });

  it('delivered but failed to remove record is logged, and drain still counts it as delivered', async () => {
    const logger = spyLogger();
    const record: OutboxRecord = {
      id: 'r1',
      partitionKey: 'tenant-1:inst-1',
      tenantId: 'tenant-1',
      event: makeEvent(),
      status: 'pending',
      attempts: 0,
      nextAttemptAt: 0,
      enqueuedAt: 0,
    };
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [record],
      update: async () => {},
      remove: async () => {
        throw new Error('remove fail');
      },
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({
      transport: async () => {},
      store,
      logger,
      clock: new ManualClock(0),
    });
    expect(await adapter.drain()).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      'OutboxNotificationAdapter: delivered but failed to remove record',
      expect.any(Error),
      expect.objectContaining({ id: 'r1', tenantId: 'tenant-1' }),
    );
  });

  it('still persists the retry state when the logger throws while reporting a failed delivery', async () => {
    const logger = throwingLogger();
    const update = vi.fn(async () => {});
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [
        {
          id: 'r1',
          partitionKey: 'tenant-1:inst-1',
          tenantId: 'tenant-1',
          event: makeEvent(),
          status: 'pending',
          attempts: 0,
          nextAttemptAt: 0,
          enqueuedAt: 0,
        },
      ],
      update,
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [],
    };
    const transport = vi.fn(async () => {
      throw new Error('transport down');
    });
    const adapter = new OutboxNotificationAdapter({
      transport,
      store,
      clock: new ManualClock(0),
      logger,
    });

    expect(await adapter.drain()).toBe(0);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'r1', lastError: 'transport down' }),
    );
  });

  it('counts a delivery as delivered even when store.remove fails (at-least-once)', async () => {
    const clock = new ManualClock(0);
    const logger = spyLogger();
    const transport = vi.fn(async () => {});
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [
        {
          id: 'r1',
          partitionKey: 'tenant-1:inst-1',
          tenantId: 'tenant-1',
          event: makeEvent(),
          status: 'pending',
          attempts: 0,
          nextAttemptAt: 0,
          enqueuedAt: 0,
        },
      ],
      update: async () => {},
      remove: async () => {
        throw new Error('remove fail');
      },
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({ transport, store, clock, logger });

    // Delivery reached the transport, so the record counts as delivered even
    // though cleanup failed — a later drain may redeliver (documented trade-off).
    expect(await adapter.drain()).toBe(1);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      'OutboxNotificationAdapter: delivered but failed to remove record',
      expect.any(Error),
      expect.objectContaining({ id: 'r1', tenantId: 'tenant-1' }),
    );
  });

  it('pending() read error is logged and returns []', async () => {
    const logger = spyLogger();
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [],
      update: async () => {},
      remove: async () => {},
      pending: async () => {
        throw new Error('pending fail');
      },
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({ transport: () => {}, store, logger });
    expect(await adapter.pending()).toEqual([]);
    expect(logger.error).toHaveBeenCalled();
  });

  it('deadLettered() read error is logged and returns []', async () => {
    const logger = spyLogger();
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [],
      update: async () => {},
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => {
        throw new Error('dead-letter read fail');
      },
    };
    const adapter = new OutboxNotificationAdapter({ transport: () => {}, store, logger });
    expect(await adapter.deadLettered()).toEqual([]);
    expect(logger.error).toHaveBeenCalled();
  });

  it('failure to persist record state after a failed delivery is logged, not thrown', async () => {
    const logger = spyLogger();
    const record: OutboxRecord = {
      id: 'r1',
      partitionKey: 'tenant-1:inst-1',
      tenantId: 'tenant-1',
      event: makeEvent(),
      status: 'pending',
      attempts: 0,
      nextAttemptAt: 0,
      enqueuedAt: 0,
    };
    const store: IOutboxStore = {
      enqueue: async () => {},
      due: async () => [record],
      update: async () => {
        throw new Error('update fail');
      },
      remove: async () => {},
      pending: async () => [],
      deadLettered: async () => [],
    };
    const adapter = new OutboxNotificationAdapter({
      transport: async () => {
        throw new Error('delivery fail');
      },
      store,
      logger,
      maxAttempts: 5,
      clock: new ManualClock(0),
    });
    expect(await adapter.drain()).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(
      'OutboxNotificationAdapter: failed to persist record state',
      expect.any(Error),
      expect.objectContaining({ id: 'r1' }),
    );
  });
});

describe('CompositeNotificationAdapter — constructor validation', () => {
  it.each([
    ['missing', undefined],
    ['a string', 'child'],
    ['an object', {}],
  ])('rejects a children option that is %s, naming the value', (_label, children) => {
    const build = (): CompositeNotificationAdapter =>
      new CompositeNotificationAdapter({ children: children as unknown as readonly never[] });

    expect(build).toThrow(ApprovalValidationError);
    expect(build).toThrow(/CompositeNotificationAdapter: children must be an array, got/);
  });

  // JS callers can pass null for either the options object or the children list.
  it.each([
    ['options', null, /got null/],
    ['children', { children: null }, /got null/],
  ])('rejects null %s with the received value named', (_label, options, message) => {
    const build = (): CompositeNotificationAdapter =>
      new CompositeNotificationAdapter(
        options as unknown as ConstructorParameters<typeof CompositeNotificationAdapter>[0],
      );

    expect(build).toThrow(ApprovalValidationError);
    expect(build).toThrow(message);
  });

  it('still reports omitted options as undefined', () => {
    const build = (): CompositeNotificationAdapter =>
      new CompositeNotificationAdapter(
        undefined as unknown as ConstructorParameters<typeof CompositeNotificationAdapter>[0],
      );

    expect(build).toThrow(/got undefined/);
  });

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['a number', 42],
  ])('rejects a %s element in children, naming the index and value', (_label, element) => {
    const build = (): CompositeNotificationAdapter =>
      new CompositeNotificationAdapter({
        children: [element] as unknown as ConstructorParameters<typeof CompositeNotificationAdapter>[0]['children'],
      });

    expect(build).toThrow(ApprovalValidationError);
    expect(build).toThrow(/CompositeNotificationAdapter: children\[0\] must be a non-null object, got/);
  });

  it('rejects an undefined element in children, naming the index', () => {
    const build = (): CompositeNotificationAdapter =>
      new CompositeNotificationAdapter({
        children: [undefined] as unknown as ConstructorParameters<typeof CompositeNotificationAdapter>[0]['children'],
      });
    expect(build).toThrow(ApprovalValidationError);
    expect(build).toThrow('CompositeNotificationAdapter: children[0] must be a non-null object, got undefined.');
  });
});

describe('CompositeNotificationAdapter', () => {
  it('fans notify to every child', async () => {
    const a = { notify: vi.fn(async () => {}) };
    const b = { notify: vi.fn(async () => {}) };
    const c = new CompositeNotificationAdapter({ children: [a, b] });
    const ev = makeEvent();
    await c.notify(ev);
    expect(a.notify).toHaveBeenCalledWith(ev);
    expect(b.notify).toHaveBeenCalledWith(ev);
  });

  it('zero children resolves as a no-op', async () => {
    const c = new CompositeNotificationAdapter({ children: [] });
    await expect(c.notify(makeEvent())).resolves.toBeUndefined();
  });

  it('a failing child does not block others; rejection logged with child identity', async () => {
    const logger = spyLogger();
    const good = { notify: vi.fn(async () => {}) };
    const bad: INotificationAdapter = {
      notify: async () => {
        throw new Error('boom');
      },
    };
    const c = new CompositeNotificationAdapter({
      children: [{ name: 'sms', adapter: bad }, good],
      logger,
    });
    await expect(c.notify(makeEvent())).resolves.toBeUndefined();
    expect(good.notify).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error.mock.calls[0]![2]).toMatchObject({ child: 'sms' });
  });

  it('captures a synchronously-throwing child', async () => {
    const logger = spyLogger();
    const sync: INotificationAdapter = {
      notify: () => {
        throw new Error('sync boom');
      },
    };
    const good = { notify: vi.fn(async () => {}) };
    const c = new CompositeNotificationAdapter({ children: [sync, good], logger });
    await expect(c.notify(makeEvent())).resolves.toBeUndefined();
    expect(good.notify).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('still resolves when the logger itself throws while reporting a child failure', async () => {
    const logger = spyLogger();
    logger.error.mockImplementation(() => {
      throw new Error('logger boom');
    });
    const bad: INotificationAdapter = {
      notify: async () => {
        throw new Error('boom');
      },
    };
    const c = new CompositeNotificationAdapter({ children: [bad, bad], logger });
    await expect(c.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('every child throwing still resolves and logs all errors', async () => {
    const logger = spyLogger();
    const mk = (): INotificationAdapter => ({
      notify: async () => {
        throw new Error('x');
      },
    });
    const c = new CompositeNotificationAdapter({ children: [mk(), mk()], logger });
    await expect(c.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('bare adapter gets a child[i] name in logs', async () => {
    const logger = spyLogger();
    const bad: INotificationAdapter = {
      notify: async () => {
        throw new Error('boom');
      },
    };
    const c = new CompositeNotificationAdapter({ children: [bad], logger });
    await c.notify(makeEvent());
    expect(logger.error.mock.calls[0]![2]).toMatchObject({ child: 'child[0]' });
  });

  it('a bare adapter that also carries a stray adapter property is still treated as bare', async () => {
    const decoy = { notify: vi.fn(async () => {}) };
    const bare = { notify: vi.fn(async () => {}), adapter: decoy };
    const c = new CompositeNotificationAdapter({ children: [bare] });
    await c.notify(makeEvent());
    expect(bare.notify).toHaveBeenCalledOnce();
    expect(decoy.notify).not.toHaveBeenCalled();
  });

  it('a child that is neither a bare adapter nor a named child is treated as bare and its failure is logged', async () => {
    const logger = spyLogger();
    // Neither `notify` (bare adapter) nor `adapter` (named child) is present.
    const malformed = { foo: 'bar' } as unknown as INotificationAdapter;
    const c = new CompositeNotificationAdapter({ children: [malformed], logger });
    await expect(c.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error.mock.calls[0]![2]).toMatchObject({ child: 'child[0]' });
    // Distinguishes this from the sibling "bare adapter" test above: that one
    // rejects with the adapter's own thrown Error, while falling through
    // isNamed's `adapter` check wraps the malformed object itself, so calling
    // `.adapter.notify(event)` on it throws a TypeError for a missing method.
    expect(logger.error.mock.calls[0]![1]).toBeInstanceOf(TypeError);
  });

  it('a child whose adapter property is explicitly null is treated as bare, not named', async () => {
    const logger = spyLogger();
    // typeof null === 'object', so isNamed needs its own `adapter !== null`
    // check independent of the `typeof adapter === 'object'` one above it.
    const malformed = { adapter: null } as unknown as INotificationAdapter;
    const c = new CompositeNotificationAdapter({ children: [malformed], logger });
    await expect(c.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error.mock.calls[0]![2]).toMatchObject({ child: 'child[0]' });
    expect(logger.error.mock.calls[0]![1]).toBeInstanceOf(TypeError);
  });
});

describe('TemplatedNotificationAdapter', () => {
  it('renders string templates with {placeholder} interpolation from event then payload', async () => {
    const sent: unknown[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: {
        'approval:approved': {
          subject: 'Doc {documentId} approved at level {level}',
          body: 'Comment: {comment}',
        },
      },
    });
    await adapter.notify(makeEvent());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      channel: 'default',
      to: ['user-1'],
      subject: 'Doc doc-1 approved at level 2',
      body: 'Comment: looks good',
    });
  });

  it('function templates are supported', async () => {
    const sent: { subject: string; body: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: {
        'approval:approved': (e) => ({ subject: `S:${e.instanceId}`, body: `B:${e.type}` }),
      },
    });
    await adapter.notify(makeEvent());
    expect(sent[0]).toMatchObject({ subject: 'S:inst-1', body: 'B:approval:approved' });
  });

  it('unknown placeholder renders to the configured token (default empty), never throws', async () => {
    const sent: { subject: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:approved': { subject: '[{nope}]', body: '' } },
    });
    await adapter.notify(makeEvent());
    expect(sent[0]!.subject).toBe('[]');
  });

  it('uses a custom unknownPlaceholderToken', async () => {
    const sent: { subject: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      unknownPlaceholderToken: 'N/A',
      templates: { 'approval:cancelled': { subject: 'reason={comment}', body: '' } },
    });
    await adapter.notify(
      makeEvent({
        type: 'approval:cancelled',
        payload: {
          instanceId: 'x',
          documentId: 'd',
          documentType: 't',
          timestamp: new Date(),
          cancelledBy: 'u',
          reason: 'r',
        } as NotificationEvent['payload'],
      }),
    );
    expect(sent[0]!.subject).toBe('reason=N/A');
  });

  it('Date placeholders render to ISO, arrays joined, objects JSON-stringified', async () => {
    const sent: { body: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:submitted': { subject: '', body: '{timestamp}|{currentApprovers}' } },
    });
    await adapter.notify(
      makeEvent({
        type: 'approval:submitted',
        timestamp: new Date('2026-01-02T03:04:05.000Z'),
        payload: {
          instanceId: 'i',
          documentId: 'd',
          documentType: 't',
          timestamp: new Date(),
          submittedBy: 'u',
          currentApprovers: ['a', 'b'],
        } as NotificationEvent['payload'],
      }),
    );
    expect(sent[0]!.body).toBe('2026-01-02T03:04:05.000Z|a, b');
  });

  it('a circular-reference object placeholder falls back to unknownPlaceholderToken instead of throwing', async () => {
    const sent: { body: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:submitted': { subject: '', body: '{circular}' } },
    });
    const circular: Record<string, unknown> = { self: null };
    circular.self = circular;
    await adapter.notify(
      makeEvent({
        type: 'approval:submitted',
        payload: {
          instanceId: 'i',
          documentId: 'd',
          documentType: 't',
          timestamp: new Date(),
          submittedBy: 'u',
          circular,
        } as NotificationEvent['payload'],
      }),
    );
    expect(sent[0]!.body).toBe('');
  });

  it('missing template + no fallback => skip (no send, no throw)', async () => {
    const send = vi.fn();
    const logger = spyLogger();
    const adapter = new TemplatedNotificationAdapter({ send, templates: {}, logger });
    await adapter.notify(makeEvent());
    expect(send).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();
  });

  it('missing per-event template uses fallbackTemplate', async () => {
    const sent: { subject: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      fallbackTemplate: { subject: 'fallback {type}', body: '' },
    });
    await adapter.notify(makeEvent());
    expect(sent[0]!.subject).toBe('fallback approval:approved');
  });

  it('empty recipients with no defaultRecipients => skip gracefully', async () => {
    const send = vi.fn();
    const logger = spyLogger();
    const adapter = new TemplatedNotificationAdapter({
      send,
      templates: { 'approval:cancelled': { subject: 's', body: 'b' } },
      logger,
    });
    await adapter.notify(makeEvent({ type: 'approval:cancelled', recipients: [] }));
    expect(send).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();
  });

  it('empty recipients fall back to defaultRecipients', async () => {
    const sent: { to: string[] }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:cancelled': { subject: 's', body: 'b' } },
      defaultRecipients: ['ops@x.com'],
    });
    await adapter.notify(makeEvent({ type: 'approval:cancelled', recipients: [] }));
    expect(sent[0]!.to).toEqual(['ops@x.com']);
  });

  it('the default recipientsFor treats an undefined event.recipients as empty, not a crash', async () => {
    const send = vi.fn();
    const logger = spyLogger();
    const adapter = new TemplatedNotificationAdapter({
      send,
      templates: { 'approval:cancelled': { subject: 's', body: 'b' } },
      logger,
    });
    await adapter.notify(makeEvent({ type: 'approval:cancelled', recipients: undefined }));
    expect(send).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();
  });

  it('custom channelFor and recipientsFor are honored', async () => {
    const sent: { channel: string; to: string[] }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:approved': { subject: 's', body: 'b' } },
      channelFor: () => 'slack',
      recipientsFor: () => ['#approvals'],
    });
    await adapter.notify(makeEvent());
    expect(sent[0]).toMatchObject({ channel: 'slack', to: ['#approvals'] });
  });

  it('a send failure is caught and logged (never throws)', async () => {
    const logger = spyLogger();
    const adapter = new TemplatedNotificationAdapter({
      send: () => {
        throw new Error('send down');
      },
      templates: { 'approval:approved': { subject: 's', body: 'b' } },
      logger,
    });
    await expect(adapter.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('still resolves when the logger itself throws while reporting a send failure', async () => {
    const logger = spyLogger();
    logger.error.mockImplementation(() => {
      throw new Error('logger boom');
    });
    const adapter = new TemplatedNotificationAdapter({
      send: () => {
        throw new Error('send down');
      },
      templates: { 'approval:approved': { subject: 's', body: 'b' } },
      logger,
    });
    await expect(adapter.notify(makeEvent())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('payload field absent on a different event type interpolates safely (no throw)', async () => {
    const sent: { body: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      // 'cancelled' payload has no `comment` field.
      templates: { 'approval:cancelled': { subject: 's', body: 'c={comment}' } },
    });
    await adapter.notify(
      makeEvent({
        type: 'approval:cancelled',
        payload: {
          instanceId: 'i',
          documentId: 'd',
          documentType: 't',
          timestamp: new Date(),
          cancelledBy: 'u',
          reason: 'r',
        } as NotificationEvent['payload'],
      }),
    );
    expect(sent[0]!.body).toBe('c=');
  });

  it('a dotted path through a null or primitive intermediate resolves to the unknown token', async () => {
    const sent: { body: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:approved': { subject: '', body: '{comment.nested}|{level.nested}' } },
    });
    await adapter.notify(
      makeEvent({
        payload: {
          instanceId: 'i',
          documentId: 'd',
          documentType: 't',
          timestamp: new Date(),
          approverId: 'a',
          level: 1,
          isFinal: false,
          comment: null,
        } as unknown as NotificationEvent['payload'],
      }),
    );
    expect(sent[0]!.body).toBe('|');
  });

  it('a field whose value is directly null resolves to the unknown token', async () => {
    const sent: { body: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:approved': { subject: '', body: 'c={comment}' } },
    });
    await adapter.notify(
      makeEvent({
        payload: {
          instanceId: 'i',
          documentId: 'd',
          documentType: 't',
          timestamp: new Date(),
          approverId: 'a',
          level: 1,
          isFinal: false,
          comment: null,
        } as unknown as NotificationEvent['payload'],
      }),
    );
    expect(sent[0]!.body).toBe('c=');
  });

  it('a malformed event with no payload at all interpolates safely (no throw)', async () => {
    const sent: { body: string }[] = [];
    const adapter = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:approved': { subject: 's', body: 'c={comment}' } },
    });
    // Bypasses the type system: a plain-JS caller could still hand the
    // adapter an event missing `payload` entirely, not just a missing field.
    await adapter.notify(
      makeEvent({ payload: undefined as unknown as NotificationEvent['payload'] }),
    );
    expect(sent[0]!.body).toBe('c=');
  });
});

describe('Notify adapters compose end-to-end', () => {
  it('Composite over a Templated + Outbox both receive the event', async () => {
    const sent: unknown[] = [];
    const templated = new TemplatedNotificationAdapter({
      send: (m) => {
        sent.push(m);
      },
      templates: { 'approval:approved': { subject: 's', body: 'b' } },
    });
    const clock = new ManualClock(0);
    const outbox = new OutboxNotificationAdapter({ transport: () => {}, clock });
    const composite = new CompositeNotificationAdapter({ children: [templated, outbox] });
    await composite.notify(makeEvent());
    expect(sent).toHaveLength(1);
    expect(await outbox.pending()).toHaveLength(1);
  });
});
