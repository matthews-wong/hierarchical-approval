/**
 * Unit tests for EscalationScheduler tick branches not reachable through the
 * integration suite: default deadlineAction, delegation-revert gating,
 * SLA re-report suppression, and the per-handler error paths.
 */
import { describe, it, expect, vi } from 'vitest';
import { EscalationScheduler } from '../../src/engine/EscalationScheduler.js';
import type { IStorageAdapter } from '../../src/adapters/IStorageAdapter.js';
import type { Logger } from '../../src/utils/Logger.js';
import { ApprovalValidationError } from '../../src/errors.js';
import type { ApprovalInstance } from '../../src/types/index.js';

const NOW = new Date('2026-08-12T12:00:00.000Z');
const PAST = new Date('2026-08-01T12:00:00.000Z');
const FUTURE = new Date('2026-08-20T12:00:00.000Z');

// Test fixture: a pending instance carrying every field the scheduler reads.
// Cast through unknown — the literal is intentionally a partial ApprovalInstance.
function makeInstance(overrides: Record<string, unknown> = {}): ApprovalInstance {
  return {
    id: 'inst-1',
    tenantId: 't',
    templateName: 'T',
    documentId: 'D-1',
    documentType: 'doc',
    submittedBy: 'alice',
    status: 'pending',
    currentLevel: 1,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    levels: [
      { level: 1, name: 'L1', status: 'pending', approvers: [{ type: 'user', userId: 'bob' }] },
    ],
    ...overrides,
  } as unknown as ApprovalInstance;
}

function makeLogger() {
  const calls = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), debug: vi.fn() };
  return { calls, logger: calls as unknown as Logger };
}

function makeScheduler(overrides: Record<string, unknown> = {}) {
  const adapter = { getOverdueInstances: vi.fn() } as unknown as IStorageAdapter;
  const { calls, logger } = makeLogger();
  const handlers = {
    onEscalate: vi.fn(async () => {}),
    onExpire: vi.fn(async () => {}),
    onSlaBreach: vi.fn(async () => {}),
    onRevertDelegation: vi.fn(async () => {}),
  };
  const scheduler = new EscalationScheduler({
    adapter,
    tenantId: 't',
    clock: { now: () => NOW },
    logger,
    ...handlers,
    ...overrides,
  });
  return { scheduler, adapter, handlers, calls };
}

describe('EscalationScheduler — expiry', () => {
  it('expired instance triggers onExpire with its stored deadlineAction and skips escalation', async () => {
    const { scheduler, adapter, handlers } = makeScheduler();
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        expiresAt: PAST,
        deadlineAction: 'reject',
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await scheduler.tick();

    expect(handlers.onExpire).toHaveBeenCalledWith('inst-1', 'reject');
    expect(handlers.onEscalate).not.toHaveBeenCalled();
  });

  it('defaults the deadlineAction to cancel when the instance omits it', async () => {
    const { scheduler, adapter, handlers } = makeScheduler();
    adapter.getOverdueInstances.mockResolvedValue([makeInstance({ expiresAt: PAST })]);

    await scheduler.tick();

    expect(handlers.onExpire).toHaveBeenCalledWith('inst-1', 'cancel');
  });

  it('an expired instance still skips escalation when no onExpire handler is wired', async () => {
    const { scheduler, adapter, handlers } = makeScheduler({ onExpire: undefined });
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        expiresAt: PAST,
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(handlers.onEscalate).not.toHaveBeenCalled();
  });
});

describe('EscalationScheduler — delegation revert', () => {
  it('reverts only pending levels whose delegatedUntil has passed', async () => {
    const { scheduler, adapter, handlers } = makeScheduler();
    const expiredLevel = {
      level: 1,
      name: 'L1',
      status: 'pending' as const,
      approvers: [{ type: 'user', userId: 'bob' }],
      delegatedUntil: PAST,
      delegatedFrom: 'alice',
    };
    const futureLevel = {
      level: 2,
      name: 'L2',
      status: 'pending' as const,
      approvers: [{ type: 'user', userId: 'carol' }],
      delegatedUntil: FUTURE,
      delegatedFrom: 'alice',
    };
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({ currentLevel: 2, levels: [expiredLevel, futureLevel] }),
    ]);

    await scheduler.tick();

    expect(handlers.onRevertDelegation).toHaveBeenCalledTimes(1);
    expect(handlers.onRevertDelegation).toHaveBeenCalledWith('inst-1', 1, 'alice');
  });

  it('does not revert a level that is no longer pending', async () => {
    const { scheduler, adapter, handlers } = makeScheduler();
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'approved' as const,
            approvers: [{ type: 'user', userId: 'bob' }],
            delegatedUntil: PAST,
            delegatedFrom: 'alice',
          },
        ],
      }),
    ]);

    await scheduler.tick();

    expect(handlers.onRevertDelegation).not.toHaveBeenCalled();
  });
});

describe('EscalationScheduler — SLA breach', () => {
  it('reports a breach and still escalates in the same tick', async () => {
    const { scheduler, adapter, handlers } = makeScheduler();
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        slaDeadlineAt: PAST,
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await scheduler.tick();

    expect(handlers.onSlaBreach).toHaveBeenCalledWith('inst-1');
    expect(handlers.onEscalate).toHaveBeenCalledWith('inst-1', 1);
  });

  it('does not re-report a breach that is already recorded', async () => {
    const { scheduler, adapter, handlers } = makeScheduler();
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        slaDeadlineAt: PAST,
        slaBreachedAt: PAST,
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await scheduler.tick();

    expect(handlers.onSlaBreach).not.toHaveBeenCalled();
    expect(handlers.onEscalate).toHaveBeenCalledWith('inst-1', 1);
  });

  it('skips breach reporting but still escalates when no onSlaBreach handler is configured', async () => {
    const { scheduler, adapter, handlers } = makeScheduler({ onSlaBreach: undefined });
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        slaDeadlineAt: PAST,
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await expect(scheduler.tick()).resolves.not.toThrow();

    expect(handlers.onEscalate).toHaveBeenCalledWith('inst-1', 1);
  });
});

describe('EscalationScheduler — reminders', () => {
  it('sends a due reminder for a pending level and still escalates in the same tick', async () => {
    const onRemind = vi.fn(async () => {});
    const { scheduler, adapter, handlers } = makeScheduler({ onRemind });
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            reminderDueAt: PAST,
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await scheduler.tick();

    expect(onRemind).toHaveBeenCalledWith('inst-1', 1);
    expect(handlers.onEscalate).toHaveBeenCalledWith('inst-1', 1);
  });

  it('does not remind a level whose reminderDueAt has not arrived yet', async () => {
    const onRemind = vi.fn(async () => {});
    const { scheduler, adapter } = makeScheduler({ onRemind });
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            reminderDueAt: FUTURE,
          },
        ],
      }),
    ]);

    await scheduler.tick();

    expect(onRemind).not.toHaveBeenCalled();
  });

  it('skips reminders entirely when no onRemind handler is configured', async () => {
    // Without the outer `if (this.onRemind)` guard, a due reminder would still
    // reach the try/catch around the call, invoke undefined, and get caught
    // and logged as a failure — resolving without throwing either way. The
    // guard's actual effect is that the attempt (and its error log) never
    // happens at all.
    const { scheduler, adapter, calls } = makeScheduler();
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            reminderDueAt: PAST,
          },
        ],
      }),
    ]);

    await expect(scheduler.tick()).resolves.not.toThrow();

    expect(calls.error).not.toHaveBeenCalledWith(
      expect.stringContaining('failed to send reminder'),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('EscalationScheduler — error paths', () => {
  it.each([
    ['missing', undefined, 'undefined'],
    ['a string', 'memory', 'memory'],
    ['an object without getOverdueInstances', {}, '[object Object]'],
  ])('rejects an adapter that is %s, naming the value', (_label, adapter, shown) => {
    // Simulates a JS caller bypassing the type checker.
    const build = (): EscalationScheduler =>
      new EscalationScheduler({ adapter: adapter as unknown as IStorageAdapter, tenantId: 't1' });

    expect(build).toThrow(ApprovalValidationError);
    expect(build).toThrow(`EscalationScheduler: adapter must be a storage adapter, got ${shown}.`);
  });

  it('logs a throwing onSlaBreach and still escalates', async () => {
    const { scheduler, adapter, handlers, calls } = makeScheduler();
    handlers.onSlaBreach.mockRejectedValue(new Error('boom'));
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        slaDeadlineAt: PAST,
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(calls.error).toHaveBeenCalledWith(
      expect.stringContaining('failed to record SLA breach'),
      expect.any(Error),
      expect.objectContaining({ tenantId: 't', instanceId: 'inst-1' }),
    );
    expect(handlers.onEscalate).toHaveBeenCalledWith('inst-1', 1);
  });

  it('a throwing onEscalate is logged and later instances are still processed', async () => {
    const { scheduler, adapter, handlers, calls } = makeScheduler();
    handlers.onEscalate
      .mockRejectedValueOnce(new Error('escalate boom'))
      .mockResolvedValue(undefined);
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        id: 'inst-1',
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
      makeInstance({
        id: 'inst-2',
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(calls.error).toHaveBeenCalledWith(
      expect.stringContaining('failed to process instance'),
      expect.any(Error),
      expect.objectContaining({ instanceId: 'inst-1' }),
    );
    expect(handlers.onEscalate).toHaveBeenCalledTimes(2);
    expect(handlers.onEscalate).toHaveBeenLastCalledWith('inst-2', 1);
  });

  it('logs a failed overdue-instances fetch and touches no handlers', async () => {
    const { scheduler, adapter, handlers, calls } = makeScheduler();
    adapter.getOverdueInstances.mockRejectedValue(new Error('db down'));

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(calls.error).toHaveBeenCalledWith(
      expect.stringContaining('failed to fetch overdue instances'),
      expect.any(Error),
      expect.objectContaining({ tenantId: 't' }),
    );
    expect(handlers.onEscalate).not.toHaveBeenCalled();
    expect(handlers.onExpire).not.toHaveBeenCalled();
    expect(handlers.onSlaBreach).not.toHaveBeenCalled();
    expect(handlers.onRevertDelegation).not.toHaveBeenCalled();
  });

  it('logs a throwing onRevertDelegation and still escalates', async () => {
    const { scheduler, adapter, handlers, calls } = makeScheduler();
    handlers.onRevertDelegation.mockRejectedValue(new Error('revert boom'));
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            delegatedUntil: PAST,
            delegatedFrom: 'alice',
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(calls.error).toHaveBeenCalledWith(
      expect.stringContaining('failed to revert delegation'),
      expect.any(Error),
      expect.objectContaining({ tenantId: 't', instanceId: 'inst-1', levelNumber: 1 }),
    );
    expect(handlers.onEscalate).toHaveBeenCalledWith('inst-1', 1);
  });

  it('logs a throwing onRemind and still escalates', async () => {
    const onRemind = vi.fn(async () => {
      throw new Error('remind boom');
    });
    const { scheduler, adapter, handlers, calls } = makeScheduler({ onRemind });
    adapter.getOverdueInstances.mockResolvedValue([
      makeInstance({
        levels: [
          {
            level: 1,
            name: 'L1',
            status: 'pending',
            approvers: [{ type: 'user', userId: 'bob' }],
            reminderDueAt: PAST,
            escalationDueAt: PAST,
          },
        ],
      }),
    ]);

    await expect(scheduler.tick()).resolves.toBeUndefined();

    expect(calls.error).toHaveBeenCalledWith(
      expect.stringContaining('failed to send reminder'),
      expect.any(Error),
      expect.objectContaining({ tenantId: 't', instanceId: 'inst-1', levelNumber: 1 }),
    );
    expect(handlers.onEscalate).toHaveBeenCalledWith('inst-1', 1);
  });
});
