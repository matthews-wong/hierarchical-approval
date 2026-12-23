import { describe, expect, it } from 'vitest';
import { ApprovalEngine, ApprovalValidationError } from '../../src/index.js';
import { MemoryAdapter } from '../../src/adapters/MemoryAdapter.js';

const MISSING_ADAPTER = /`adapter` option/;

describe('ApprovalEngine construction', () => {
  it.each([
    ['omitted', {}],
    ['undefined', { adapter: undefined }],
    ['null', { adapter: null }],
  ])('throws a validation error naming the adapter option when it is %s', (_label, opts) => {
    // Plain-JS callers can hand over what the types forbid.
    const construct = () => new ApprovalEngine(opts as never);
    expect(construct).toThrow(ApprovalValidationError);
    expect(construct).toThrow(MISSING_ADAPTER);
  });

  it('throws a validation error when the options object itself is missing', () => {
    // @ts-expect-error -- options are required by the type; a JS caller may omit them.
    const construct = () => new ApprovalEngine(undefined);
    expect(construct).toThrow(ApprovalValidationError);
    expect(construct).toThrow(MISSING_ADAPTER);
  });

  it('names every required storage method an adapter is missing', () => {
    const adapter = new MemoryAdapter();
    const incomplete = {
      ...adapter,
      saveTemplate: adapter.saveTemplate.bind(adapter),
    };
    const construct = () => new ApprovalEngine({ adapter: incomplete as never });
    expect(construct).toThrow(ApprovalValidationError);
    expect(construct).toThrow(/missing.*getTemplate.*appendAuditEntry/);
    expect(construct).not.toThrow(/saveTemplate/);
  });

  it('reports exactly one method when only that one is missing', () => {
    const adapter = new MemoryAdapter();
    const incomplete = Object.create(adapter, { countInstances: { value: undefined } });
    const construct = () => new ApprovalEngine({ adapter: incomplete as never });
    expect(construct).toThrow(/missing required IStorageAdapter methods: countInstances$/);
  });

  it.each([
    ['a string', 'x'],
    ['null', null],
    ['an empty object', {}],
  ])('treats a present but non-function member (%s) as missing', (_label, value) => {
    const adapter = new MemoryAdapter();
    const broken = Object.create(adapter, { getTemplate: { value } });
    const construct = () => new ApprovalEngine({ adapter: broken as never });
    expect(construct).toThrow(/missing required IStorageAdapter methods: getTemplate$/);
  });

  it('names two non-function members when both are present but not callable', () => {
    const adapter = new MemoryAdapter();
    const broken = Object.create(adapter, {
      getTemplate: { value: null },
      saveTemplate: { value: {} },
    });
    const construct = () => new ApprovalEngine({ adapter: broken as never });
    expect(construct).toThrow(ApprovalValidationError);
    expect(construct).toThrow(/getTemplate/);
    expect(construct).toThrow(/saveTemplate/);
  });

  it('constructs with only an adapter and starts with no templates', async () => {
    const engine = new ApprovalEngine({ adapter: new MemoryAdapter() });
    try {
      await expect(engine.listTemplates()).resolves.toEqual([]);
    } finally {
      await engine.shutdown();
    }
  });
});
