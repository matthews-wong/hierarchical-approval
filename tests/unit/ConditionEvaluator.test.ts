import { describe, it, expect, afterEach } from 'vitest';
import {
  evaluateConditions,
  registerConditionOperator,
  toComparableNumber,
} from '../../src/engine/ConditionEvaluator.js';
import type { ConditionRule } from '../../src/types/index.js';

describe('ConditionEvaluator', () => {
  const extraLevel = {
    level: 3,
    name: 'CFO',
    approvers: [{ type: 'user' as const, userId: 'cfo' }],
    mode: 'any' as const,
  };

  it('adds levels when condition matches', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'amount', operator: '>', value: 10000 }, addLevels: [extraLevel] },
    ];
    const result = evaluateConditions(rules, { amount: 15000 });
    expect(result.addLevels).toHaveLength(1);
    expect(result.addLevels[0]?.level).toBe(3);
  });

  it('does not add levels when condition does not match', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'amount', operator: '>', value: 10000 }, addLevels: [extraLevel] },
    ];
    const result = evaluateConditions(rules, { amount: 5000 });
    expect(result.addLevels).toHaveLength(0);
  });

  it('ignores conditions with non-existent fields in context', () => {
    const rules: ConditionRule[] = [
      {
        when: { field: 'nonExistentField', operator: '==', value: 'someValue' },
        addLevels: [extraLevel],
      },
    ];
    const result = evaluateConditions(rules, {});
    expect(result.addLevels).toHaveLength(0);
  });

  it('handles undefined values in context safely', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'amount', operator: '>', value: 5000 }, addLevels: [extraLevel] },
    ];
    // Test when 'amount' is explicitly undefined
    const result = evaluateConditions(rules, { amount: undefined });
    expect(result.addLevels).toHaveLength(0);
  });

  it('skips levels by number', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'fastTrack', operator: '==', value: true }, skipLevels: [2] },
    ];
    const result = evaluateConditions(rules, { fastTrack: true });
    expect(result.skipLevels.has(2)).toBe(true);
  });

  it('evaluates AND logic across condition array', () => {
    const rules: ConditionRule[] = [
      {
        when: [
          { field: 'amount', operator: '>', value: 5000 },
          { field: 'dept', operator: '==', value: 'engineering' },
        ],
        addLevels: [extraLevel],
      },
    ];
    expect(evaluateConditions(rules, { amount: 6000, dept: 'engineering' }).addLevels).toHaveLength(
      1,
    );
    expect(evaluateConditions(rules, { amount: 6000, dept: 'finance' }).addLevels).toHaveLength(0);
  });

  it('a bare empty condition array is vacuously true and always matches', () => {
    const rules: ConditionRule[] = [{ when: [], addLevels: [extraLevel] }];
    expect(evaluateConditions(rules, {}).addLevels).toHaveLength(1);
    expect(evaluateConditions(rules, { anything: 'at all' }).addLevels).toHaveLength(1);
  });

  it('resolves nested dot-path fields', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'vendor.country', operator: '==', value: 'US' }, addLevels: [extraLevel] },
    ];
    const result = evaluateConditions(rules, { vendor: { country: 'US' } });
    expect(result.addLevels).toHaveLength(1);
  });

  it('handles in / not_in operators', () => {
    const inRule: ConditionRule[] = [
      { when: { field: 'type', operator: 'in', value: ['A', 'B'] }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(inRule, { type: 'A' }).addLevels).toHaveLength(1);
    expect(evaluateConditions(inRule, { type: 'C' }).addLevels).toHaveLength(0);
  });

  it('handles not_in operator', () => {
    const notInRule: ConditionRule[] = [
      {
        when: { field: 'region', operator: 'not_in', value: ['EU', 'APAC'] },
        addLevels: [extraLevel],
      },
    ];
    expect(evaluateConditions(notInRule, { region: 'US' }).addLevels).toHaveLength(1);
    expect(evaluateConditions(notInRule, { region: 'EU' }).addLevels).toHaveLength(0);
  });

  it('missing dot-path segment resolves to undefined instead of throwing', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'vendor.country', operator: '==', value: 'US' }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(rules, {}).addLevels).toHaveLength(0);
    expect(evaluateConditions(rules, { vendor: { region: 'EU' } }).addLevels).toHaveLength(0);
  });

  it('a null intermediate dot-path segment resolves to undefined rather than throwing', () => {
    // getField stops traversal and returns undefined when any segment is null —
    // the obj !== null guard in its reduce prevents TypeError on null[key].
    const rules: ConditionRule[] = [
      { when: { field: 'vendor.country', operator: '==', value: 'US' }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(rules, { vendor: null }).addLevels).toHaveLength(0);
  });

  it('in does not fire when the actual field is missing; not_in fires because undefined is not in the list', () => {
    // This asymmetry is intentional: not_in means "is not restricted to these values",
    // which is vacuously true when the field is absent. Callers that need strict presence
    // must combine not_in with an existence check.
    const inRule: ConditionRule[] = [
      { when: { field: 'region', operator: 'in', value: ['EU', 'APAC'] }, addLevels: [extraLevel] },
    ];
    const notInRule: ConditionRule[] = [
      { when: { field: 'region', operator: 'not_in', value: ['EU', 'APAC'] }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(inRule, {}).addLevels).toHaveLength(0);
    expect(evaluateConditions(notInRule, {}).addLevels).toHaveLength(1);

    // Key present but explicitly set to undefined behaves identically to key absent:
    // undefined is not included in the list, so not_in still fires.
    expect(evaluateConditions(inRule, { region: undefined }).addLevels).toHaveLength(0);
    expect(evaluateConditions(notInRule, { region: undefined }).addLevels).toHaveLength(1);

    // null is also not in the list, so the same asymmetry applies.
    expect(evaluateConditions(inRule, { region: null }).addLevels).toHaveLength(0);
    expect(evaluateConditions(notInRule, { region: null }).addLevels).toHaveLength(1);
  });

  it('non-array in / not_in values never match', () => {
    const inRule: ConditionRule[] = [
      { when: { field: 'type', operator: 'in', value: 'A' }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(inRule, { type: 'A' }).addLevels).toHaveLength(0);

    const notInRule: ConditionRule[] = [
      { when: { field: 'type', operator: 'not_in', value: 'A' }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(notInRule, { type: 'B' }).addLevels).toHaveLength(0);
  });

  it('unknown operator throws an error naming the operator', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'amount', operator: 'between', value: [1, 10] }, addLevels: [extraLevel] },
    ];
    expect(() => evaluateConditions(rules, { amount: 5 })).toThrow(
      /Unknown condition operator "between"/,
    );
  });

  it('a matching rule applies both addLevels and skipLevels mutations', () => {
    const rules: ConditionRule[] = [
      {
        when: { field: 'fastTrack', operator: '==', value: true },
        addLevels: [extraLevel],
        skipLevels: [2, 4],
      },
    ];
    const result = evaluateConditions(rules, { fastTrack: true });
    expect(result.addLevels).toHaveLength(1);
    expect(result.skipLevels.has(2)).toBe(true);
    expect(result.skipLevels.has(4)).toBe(true);
  });

  it('handles <, >=, <=, != operators', () => {
    const ltRule: ConditionRule[] = [
      { when: { field: 'amount', operator: '<', value: 10000 }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(ltRule, { amount: 5000 }).addLevels).toHaveLength(1);
    expect(evaluateConditions(ltRule, { amount: 15000 }).addLevels).toHaveLength(0);

    const gteRule: ConditionRule[] = [
      { when: { field: 'amount', operator: '>=', value: 10000 }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(gteRule, { amount: 10000 }).addLevels).toHaveLength(1);
    expect(evaluateConditions(gteRule, { amount: 9999 }).addLevels).toHaveLength(0);

    const lteRule: ConditionRule[] = [
      { when: { field: 'amount', operator: '<=', value: 10000 }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(lteRule, { amount: 10000 }).addLevels).toHaveLength(1);
    expect(evaluateConditions(lteRule, { amount: 10001 }).addLevels).toHaveLength(0);

    const neqRule: ConditionRule[] = [
      { when: { field: 'dept', operator: '!=', value: 'finance' }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(neqRule, { dept: 'engineering' }).addLevels).toHaveLength(1);
    expect(evaluateConditions(neqRule, { dept: 'finance' }).addLevels).toHaveLength(0);
  });

  it('== matches identical primitive values', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'code', operator: '==', value: 100 }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(rules, { code: 100 }).addLevels).toHaveLength(1);
  });

  it('== does not coerce between string and number', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'code', operator: '==', value: 100 }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(rules, { code: '100' }).addLevels).toHaveLength(0);
  });

  it('== matches a null field value when the rule also expects null', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'override', operator: '==', value: null }, addLevels: [extraLevel] },
    ];
    // null === null → match
    expect(evaluateConditions(rules, { override: null }).addLevels).toHaveLength(1);
    // non-null value → no match
    expect(evaluateConditions(rules, { override: 'yes' }).addLevels).toHaveLength(0);
    // absent field (undefined) !== null → no match
    expect(evaluateConditions(rules, {}).addLevels).toHaveLength(0);
  });

  it('!= fires when the field value is null and the rule expects a non-null value', () => {
    const rules: ConditionRule[] = [
      { when: { field: 'dept', operator: '!=', value: 'finance' }, addLevels: [extraLevel] },
    ];
    // null !== 'finance' → fires
    expect(evaluateConditions(rules, { dept: null }).addLevels).toHaveLength(1);
    // 'finance' !== 'finance' is false → does not fire
    expect(evaluateConditions(rules, { dept: 'finance' }).addLevels).toHaveLength(0);
  });

  it('!= fires when the field is absent — undefined !== non-undefined is true', () => {
    // An absent field resolves to undefined. Unlike == (where undefined === null
    // is false and the rule does not fire), != uses !==, so undefined !== any
    // non-undefined expected value is true and the rule fires. Callers that need
    // strict presence should combine != with an explicit presence guard.
    const rules: ConditionRule[] = [
      { when: { field: 'dept', operator: '!=', value: 'finance' }, addLevels: [extraLevel] },
    ];
    // absent field → undefined !== 'finance' → fires
    expect(evaluateConditions(rules, {}).addLevels).toHaveLength(1);
    // absent field against null expected value → undefined !== null → also fires
    const nullExpected: ConditionRule[] = [
      { when: { field: 'dept', operator: '!=', value: null }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(nullExpected, {}).addLevels).toHaveLength(1);
  });

  it('a custom operator registered with registerConditionOperator is applied', () => {
    registerConditionOperator(
      'starts_with',
      (actual, expected) => typeof actual === 'string' && actual.startsWith(String(expected)),
    );
    const rules: ConditionRule[] = [
      { when: { field: 'dept', operator: 'starts_with', value: 'eng' }, addLevels: [extraLevel] },
    ];
    expect(evaluateConditions(rules, { dept: 'engineering' }).addLevels).toHaveLength(1);
    expect(evaluateConditions(rules, { dept: 'sales' }).addLevels).toHaveLength(0);
  });

  it('registerConditionOperator refuses to shadow a built-in operator', () => {
    expect(() => registerConditionOperator('>', () => true)).toThrow(
      /is a built-in and cannot be overridden/,
    );
  });
  describe('numeric operators reject non-numeric operands', () => {
    // Regression guard: Number(null/''/'  '/[]/false) is 0, which made every one of
    // these match `< 5000` and skip the levels the rule guards. See toComparableNumber.
    const notComparable: Array<[string, unknown]> = [
      ['null', null],
      ['undefined', undefined],
      ['empty string', ''],
      ['whitespace string', '   '],
      ['empty array', []],
      ['single-element array', [5]],
      ['false', false],
      ['true', true],
      ['plain object', {}],
      ['non-numeric string', 'abc'],
      ['NaN', NaN],
      ['Infinity', Infinity],
    ];

    for (const [label, value] of notComparable) {
      it(`treats ${label} as not comparable for < (no match)`, () => {
        const rules: ConditionRule[] = [
          { when: { field: 'amount', operator: '<', value: 5000 }, addLevels: [extraLevel] },
        ];
        expect(evaluateConditions(rules, { amount: value }).addLevels).toHaveLength(0);
      });

      it(`treats ${label} as not comparable for > (no match)`, () => {
        const rules: ConditionRule[] = [
          { when: { field: 'amount', operator: '>', value: -1 }, addLevels: [extraLevel] },
        ];
        expect(evaluateConditions(rules, { amount: value }).addLevels).toHaveLength(0);
      });
    }

    it('does not skip approval levels when the guarded field is null', () => {
      // The bypass this fix exists to prevent: a low-value fast-track rule must not
      // fire on a document whose amount never got populated.
      const rules: ConditionRule[] = [
        { when: { field: 'amount', operator: '<', value: 5000 }, skipLevels: [2, 3] },
      ];
      expect(evaluateConditions(rules, { amount: null }).skipLevels.size).toBe(0);
      expect(evaluateConditions(rules, { amount: 4999 }).skipLevels.size).toBe(2);
    });

    it('rejects a non-comparable value on the RULE side too', () => {
      const rules: ConditionRule[] = [
        { when: { field: 'amount', operator: '>', value: null }, addLevels: [extraLevel] },
      ];
      expect(evaluateConditions(rules, { amount: 100 }).addLevels).toHaveLength(0);
    });

    it('still compares numeric strings, bigints and Dates', () => {
      const rules: ConditionRule[] = [
        { when: { field: 'amount', operator: '>', value: 5000 }, addLevels: [extraLevel] },
      ];
      expect(evaluateConditions(rules, { amount: '6000' }).addLevels).toHaveLength(1);
      expect(evaluateConditions(rules, { amount: ' 6e3 ' }).addLevels).toHaveLength(1);
      expect(evaluateConditions(rules, { amount: 6000n }).addLevels).toHaveLength(1);
      expect(evaluateConditions(rules, { amount: '4000' }).addLevels).toHaveLength(0);

      const dateRule: ConditionRule[] = [
        {
          when: { field: 'dueDate', operator: '<', value: new Date('2026-06-01') },
          addLevels: [extraLevel],
        },
      ];
      expect(
        evaluateConditions(dateRule, { dueDate: new Date('2026-01-01') }).addLevels,
      ).toHaveLength(1);
      expect(
        evaluateConditions(dateRule, { dueDate: new Date('2026-12-01') }).addLevels,
      ).toHaveLength(0);
      expect(evaluateConditions(dateRule, { dueDate: new Date('nope') }).addLevels).toHaveLength(0);
    });

    it('>= and <= are equally strict about non-numeric operands', () => {
      const gte: ConditionRule[] = [
        { when: { field: 'amount', operator: '>=', value: 0 }, addLevels: [extraLevel] },
      ];
      const lte: ConditionRule[] = [
        { when: { field: 'amount', operator: '<=', value: 0 }, addLevels: [extraLevel] },
      ];
      // Under Number() coercion both of these matched, because null became 0.
      expect(evaluateConditions(gte, { amount: null }).addLevels).toHaveLength(0);
      expect(evaluateConditions(lte, { amount: null }).addLevels).toHaveLength(0);
      expect(evaluateConditions(gte, { amount: 0 }).addLevels).toHaveLength(1);
      expect(evaluateConditions(lte, { amount: 0 }).addLevels).toHaveLength(1);
    });
  });
  describe('toComparableNumber', () => {
    it('returns the number for comparable values', () => {
      expect(toComparableNumber(42)).toBe(42);
      expect(toComparableNumber(-1.5)).toBe(-1.5);
      expect(toComparableNumber('  100  ')).toBe(100);
      expect(toComparableNumber(7n)).toBe(7);
      expect(toComparableNumber(new Date(1500))).toBe(1500);
    });

    it('returns null for everything that is not unambiguously a number', () => {
      for (const value of [
        null,
        undefined,
        '',
        '   ',
        'abc',
        [],
        [1],
        {},
        true,
        false,
        NaN,
        Infinity,
        -Infinity,
        new Date('nope'),
      ]) {
        expect(toComparableNumber(value)).toBeNull();
      }
    });
  });
  describe('dot-path resolution reads own properties only', () => {
    // Regression guard: `key in obj` walked the prototype chain, so a polluted
    // Object.prototype could satisfy a condition and skip approval levels.
    const POLLUTED_KEY = 'isFastTrack';

    afterEach(() => {
      delete (Object.prototype as Record<string, unknown>)[POLLUTED_KEY];
    });

    it('does not let a polluted Object.prototype skip approval levels', () => {
      (Object.prototype as Record<string, unknown>)[POLLUTED_KEY] = true;
      const rules: ConditionRule[] = [
        { when: { field: POLLUTED_KEY, operator: '==', value: true }, skipLevels: [2, 3] },
      ];
      expect(evaluateConditions(rules, { amount: 1 }).skipLevels.size).toBe(0);
      // An own property of the same name is still honoured.
      expect(evaluateConditions(rules, { [POLLUTED_KEY]: true }).skipLevels.size).toBe(2);
    });

    it('does not let a polluted Object.prototype add approval levels', () => {
      (Object.prototype as Record<string, unknown>)[POLLUTED_KEY] = true;
      const rules: ConditionRule[] = [
        { when: { field: POLLUTED_KEY, operator: '==', value: true }, addLevels: [extraLevel] },
      ];
      expect(evaluateConditions(rules, {}).addLevels).toHaveLength(0);
    });

    it('does not resolve inherited members through a nested segment', () => {
      (Object.prototype as Record<string, unknown>)[POLLUTED_KEY] = true;
      const rules: ConditionRule[] = [
        {
          when: { field: `vendor.${POLLUTED_KEY}`, operator: '==', value: true },
          addLevels: [extraLevel],
        },
      ];
      expect(evaluateConditions(rules, { vendor: { country: 'US' } }).addLevels).toHaveLength(0);
    });

    it('does not expose __proto__, constructor, prototype or toString', () => {
      for (const field of ['__proto__', 'constructor', 'prototype', 'toString']) {
        const rules: ConditionRule[] = [
          { when: { field, operator: '==', value: undefined }, addLevels: [extraLevel] },
        ];
        // `== undefined` matches only when the path resolved to nothing, so a match
        // proves the segment was never read off the prototype chain.
        expect(evaluateConditions(rules, {}).addLevels).toHaveLength(1);
      }
    });

    it('still resolves own properties, array indices and null-prototype objects', () => {
      const nested: ConditionRule[] = [
        { when: { field: 'vendor.country', operator: '==', value: 'US' }, addLevels: [extraLevel] },
      ];
      expect(evaluateConditions(nested, { vendor: { country: 'US' } }).addLevels).toHaveLength(1);

      const indexed: ConditionRule[] = [
        { when: { field: 'lines.0.sku', operator: '==', value: 'A-1' }, addLevels: [extraLevel] },
      ];
      expect(evaluateConditions(indexed, { lines: [{ sku: 'A-1' }] }).addLevels).toHaveLength(1);

      const bare = Object.create(null) as Record<string, unknown>;
      bare['amount'] = 9000;
      const onBare: ConditionRule[] = [
        { when: { field: 'amount', operator: '>', value: 5000 }, addLevels: [extraLevel] },
      ];
      expect(evaluateConditions(onBare, bare).addLevels).toHaveLength(1);
    });
  });
});
