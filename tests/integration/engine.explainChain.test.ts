import { describe, it, expect, beforeEach } from 'vitest';
import { ApprovalEngine } from '../../src/engine/ApprovalEngine.js';
import { MemoryAdapter } from '../../src/adapters/MemoryAdapter.js';
import { ApprovalTemplateNotFoundError } from '../../src/errors.js';

const u = (n: number, name: string, userId: string) => ({
  level: n,
  name,
  approvers: [{ type: 'user' as const, userId }],
  mode: 'any' as const,
});

describe('explainChain', () => {
  let engine: ApprovalEngine;

  beforeEach(async () => {
    engine = new ApprovalEngine({ adapter: new MemoryAdapter() });
    await engine.defineTemplate({
      name: 'PO',
      documentType: 'purchase_order',
      levels: [u(1, 'Manager', 'mgr'), u(2, 'Finance', 'fin')],
      conditions: [
        // 0: adds the CFO for large amounts
        { when: { field: 'amount', operator: '>', value: 10000 }, addLevels: [u(3, 'CFO', 'cfo')] },
        // 1: skips Finance for internal transfers
        { when: { field: 'category', operator: '==', value: 'internal' }, skipLevels: [2] },
      ],
    });
  });

  it('marks statically declared levels as coming from the template', async () => {
    const e = await engine.explainChain('PO', { amount: 1 }, 'buyer');
    expect(e.templateName).toBe('PO');
    expect(e.levels.map((l) => [l.level, l.source])).toEqual([
      [1, 'template'],
      [2, 'template'],
    ]);
  });

  it('names the rule that added a level', async () => {
    const e = await engine.explainChain('PO', { amount: 20000 }, 'buyer');
    const cfo = e.levels.find((l) => l.level === 3);
    expect(cfo?.source).toBe('condition');
    expect(cfo?.addedByRule).toBe(0);
    expect(cfo?.name).toBe('CFO');
  });

  it('names the rule that skipped a level', async () => {
    const e = await engine.explainChain('PO', { category: 'internal' }, 'buyer');
    expect(e.levels.map((l) => l.level)).toEqual([1]);
    expect(e.skipped).toEqual([{ level: 2, name: 'Finance', skippedByRule: 1 }]);
  });

  it('reports every rule, matched or not, with what it would do', async () => {
    const e = await engine.explainChain('PO', { amount: 1 }, 'buyer');
    expect(e.rules).toEqual([
      { index: 0, matched: false, addsLevels: [3], skipsLevels: [] },
      { index: 1, matched: false, addsLevels: [], skipsLevels: [2] },
    ]);
  });

  it('marks the rules that did fire', async () => {
    const e = await engine.explainChain('PO', { amount: 20000, category: 'internal' }, 'buyer');
    expect(e.rules.map((r) => r.matched)).toEqual([true, true]);
    expect(e.levels.map((l) => l.level)).toEqual([1, 3]);
  });

  it('resolves approvers per level', async () => {
    const e = await engine.explainChain('PO', { amount: 20000 }, 'buyer');
    expect(e.levels.map((l) => l.resolvedApprovers)).toEqual([['mgr'], ['fin'], ['cfo']]);
  });

  it('still lists a level whose approvers cannot be resolved, with the reason', async () => {
    await engine.defineTemplate({
      name: 'ROLE',
      documentType: 'role',
      levels: [
        { level: 1, name: 'Team', approvers: [{ type: 'role', role: 'nobody' }], mode: 'any' },
      ],
    });
    const e = await engine.explainChain('ROLE', {}, 'buyer');
    expect(e.levels[0]?.resolvedApprovers).toEqual([]);
    // Naming the level with the unresolvable approver is the whole point.
    expect(e.levels[0]?.resolutionError).toMatch(/orgProvider/);
  });

  it('reports a broken rule against that rule rather than throwing', async () => {
    await engine.defineTemplate({
      name: 'BROKEN',
      documentType: 'broken',
      levels: [u(1, 'L', 'a')],
      conditions: [
        { when: { field: 'x', operator: 'never_registered', value: 1 }, skipLevels: [1] },
      ],
    });

    const e = await engine.explainChain('BROKEN', { x: 1 }, 'buyer');
    expect(e.rules[0]?.error).toMatch(/Unknown condition operator "never_registered"/);
    expect(e.rules[0]?.matched).toBe(false);
    // The explanation is least useful at exactly the moment it would throw.
    expect(e.levels.map((l) => l.level)).toEqual([1]);
  });

  it('marks a sub-workflow level and does not resolve approvers for it', async () => {
    await engine.defineTemplate({
      name: 'CHILD',
      documentType: 'child',
      levels: [u(1, 'Board', 'chair')],
    });
    await engine.defineTemplate({
      name: 'PARENT',
      documentType: 'parent',
      levels: [
        {
          level: 1,
          name: 'Board approval',
          mode: 'any',
          approvers: [],
          subWorkflow: { templateName: 'CHILD' },
        },
      ],
    });

    const e = await engine.explainChain('PARENT', {}, 'buyer');
    expect(e.levels[0]?.subWorkflowTemplate).toBe('CHILD');
    expect(e.levels[0]?.resolvedApprovers).toEqual([]);
    expect(e.levels[0]?.resolutionError).toBeUndefined();
  });

  it('agrees with what submit() actually builds', async () => {
    const data = { amount: 20000 };
    const e = await engine.explainChain('PO', data, 'buyer');
    const i = await engine.submit({
      templateName: 'PO',
      documentId: 'po-1',
      documentType: 'purchase_order',
      submittedBy: 'buyer',
      data,
    });
    expect(e.levels.map((l) => l.level)).toEqual(i.levels.map((l) => l.level));
  });

  it('throws ApprovalTemplateNotFoundError for a template that does not exist', async () => {
    await expect(engine.explainChain('nope', {}, 'buyer')).rejects.toThrow(ApprovalTemplateNotFoundError);
  });

  it('attributes a skip to the first matching rule when two rules skip the same level', async () => {
    await engine.defineTemplate({
      name: 'DUP-SKIP',
      documentType: 'memo',
      levels: [u(1, 'A', 'a'), u(2, 'B', 'b')],
      conditions: [
        // 0: skips B for internal transfers
        { when: { field: 'internal', operator: '==', value: true }, skipLevels: [2] },
        // 1: also skips B for a different reason - should not steal the attribution
        { when: { field: 'lowRisk', operator: '==', value: true }, skipLevels: [2] },
      ],
    });

    const e = await engine.explainChain('DUP-SKIP', { internal: true, lowRisk: true }, 'buyer');
    expect(e.skipped).toEqual([{ level: 2, name: 'B', skippedByRule: 0 }]);
  });

  it('sorts multiple skipped levels ascending by level', async () => {
    // Rule 0 fires before rule 1, so the natural (unsorted) evaluation order
    // would attribute level 3 before level 1 — only the sort puts 1 first.
    await engine.defineTemplate({
      name: 'MULTI-SKIP',
      documentType: 'memo',
      levels: [u(1, 'A', 'a'), u(2, 'B', 'b'), u(3, 'C', 'c')],
      conditions: [
        { when: { field: 'skipC', operator: '==', value: true }, skipLevels: [3] },
        { when: { field: 'skipA', operator: '==', value: true }, skipLevels: [1] },
      ],
    });

    const e = await engine.explainChain('MULTI-SKIP', { skipA: true, skipC: true }, 'buyer');
    expect(e.skipped.map((s) => s.level)).toEqual([1, 3]);
    expect(e.skipped).toEqual([
      { level: 1, name: 'A', skippedByRule: 1 },
      { level: 3, name: 'C', skippedByRule: 0 },
    ]);
  });

  it('attributes an add to the first matching rule when two rules add the same level', async () => {
    await engine.defineTemplate({
      name: 'DUP-ADD',
      documentType: 'memo',
      levels: [u(1, 'A', 'a')],
      conditions: [
        // 0: adds CFO for large amounts
        { when: { field: 'amount', operator: '>', value: 10000 }, addLevels: [u(2, 'CFO', 'cfo')] },
        // 1: also adds CFO for high-risk documents - should not steal the attribution
        { when: { field: 'highRisk', operator: '==', value: true }, addLevels: [u(2, 'CFO', 'cfo')] },
      ],
    });

    const e = await engine.explainChain('DUP-ADD', { amount: 20000, highRisk: true }, 'buyer');
    const cfo = e.levels.find((l) => l.level === 2);
    expect(cfo?.addedByRule).toBe(0);
  });

  it('returns empty rules and skipped arrays for a template with no conditions', async () => {
    await engine.defineTemplate({
      name: 'NOCOND',
      documentType: 'memo',
      levels: [u(1, 'Manager', 'mgr'), u(2, 'Finance', 'fin')],
    });
    const e = await engine.explainChain('NOCOND', {}, 'buyer');
    expect(e.rules).toEqual([]);
    expect(e.skipped).toEqual([]);
    expect(e.levels).toHaveLength(2);
    expect(e.levels.every((l) => l.source === 'template')).toBe(true);
  });

  it('returns empty active levels and full skipped list when all levels are skipped', async () => {
    await engine.defineTemplate({
      name: 'SKIP-ALL',
      documentType: 'memo',
      levels: [u(1, 'Manager', 'mgr'), u(2, 'Finance', 'fin')],
      conditions: [
        { when: { field: 'bypass', operator: '==', value: true }, skipLevels: [1, 2] },
      ],
    });
    // submit() would throw ApprovalValidationError here; explainChain describes what would happen
    const e = await engine.explainChain('SKIP-ALL', { bypass: true }, 'buyer');
    expect(e.levels).toEqual([]);
    expect(e.rules).toHaveLength(1);
    expect(e.rules[0]?.skipsLevels).toEqual([1, 2]);
    expect(e.skipped).toHaveLength(2);
    expect(e.skipped.map((s) => s.level)).toEqual([1, 2]);
    expect(e.skipped.every((s) => s.skippedByRule === 0)).toBe(true);
  });
});
