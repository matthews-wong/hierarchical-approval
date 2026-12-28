import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const EXAMPLES_DIR = join(process.cwd(), 'examples');
const EXAMPLE_TIMEOUT_MS = 15_000;
const README_ROW = /^\| \*\*([\w-]+)\*\* \|/gm;

const exampleNames = readdirSync(EXAMPLES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

type Mod = Record<string, unknown>;

/** Per-example assertions against named exports. Added as examples gain exports. */
const EXAMPLE_ASSERTIONS: Partial<Record<string, (mod: Mod) => void>> = {
  'purchase-order': (mod) => {
    const r = mod['result'] as { po1Status: string; po2Status: string; po3Status: string; pendingTotal: number };
    expect(r.po1Status).toBe('approved');
    expect(r.po2Status).toBe('approved');
    expect(r.po3Status).toBe('rejected');
    expect(r.pendingTotal).toBe(0);
  },
  'decision-modes': (mod) => {
    const r = mod['result'] as { r1Status: string; c1Status: string };
    expect(r.r1Status).toBe('approved');
    expect(r.c1Status).toBe('approved');
  },
  'delegation-escalation': (mod) => {
    const r = mod['result'] as { t1Status: string; auditEntryCount: number };
    expect(r.t1Status).toBe('approved');
    // submit + delegate + reassign + escalate + approve (level 1) + approve (level 2) = ≥6 audit entries
    expect(r.auditEntryCount).toBeGreaterThanOrEqual(6);
  },
  'webhook-notifications': (mod) => {
    const r = mod['result'] as { verifiedCount: number; rejectedCount: number };
    // Four events: submitted, level-1 approved, level-2 approved, completed. One forged request is rejected.
    expect(r.verifiedCount).toBe(4);
    expect(r.rejectedCount).toBe(1);
  },
  'rbac-authorization': (mod) => {
    const r = mod['result'] as { finalStatus: string; deniedActorId: string };
    expect(r.finalStatus).toBe('approved');
    expect(r.deniedActorId).toBe('eve');
  },
  'composite-authorization': (mod) => {
    const r = mod['result'] as { finalStatus: string; deniedActorId: string };
    expect(r.finalStatus).toBe('approved');
    // alice holds only dept_head, not budget_owner — denied by the AND composite
    expect(r.deniedActorId).toBe('alice');
  },
  'conditional-chain': (mod) => {
    type Preview = { levelCount: number; conditionsApplied: readonly number[] };
    const r = mod['result'] as { standard: Preview; over25k: Preview; over100k: Preview; trusted: Preview };
    expect(r.standard.levelCount).toBe(2); // Manager + Finance, no conditions
    expect(r.standard.conditionsApplied).toEqual([]);
    expect(r.over25k.levelCount).toBe(3);  // + CFO
    expect(r.over25k.conditionsApplied).toEqual([0]); // amount > 25k
    expect(r.over100k.levelCount).toBe(4); // + CFO + Board
    expect(r.over100k.conditionsApplied).toEqual([0, 1]); // amount > 25k and > 100k
    expect(r.trusted.levelCount).toBe(2);  // Finance skipped, CFO added
    expect(r.trusted.conditionsApplied).toEqual([0, 2]); // amount > 25k + trusted vendor
  },
};

describe('examples', () => {
  it('has at least one example directory (guards against vacuous it.each)', () => {
    expect(exampleNames.length).toBeGreaterThan(0);
  });

  let savedExitCode: NodeJS.Process['exitCode'];

  beforeEach(() => {
    savedExitCode = process.exitCode;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.exitCode = savedExitCode;
    vi.restoreAllMocks();
  });

  it('lists exactly the shipped examples in the examples README', () => {
    expect(exampleNames.length).toBeGreaterThan(0);
    const readme = readFileSync(join(EXAMPLES_DIR, 'README.md'), 'utf8');
    const documented = [...readme.matchAll(README_ROW)].map((match) => match[1]);
    expect([...exampleNames].sort()).toEqual(documented.sort());
  });

  // Each script throws on a failed assertion of its own, so a clean import
  // means the example still matches the current API.
  it.each(exampleNames)(
    '%s runs to completion',
    async (name) => {
      const entry = pathToFileURL(join(EXAMPLES_DIR, name, 'index.mjs')).href;
      const mod = (await import(/* @vite-ignore */ entry)) as Mod;
      expect(mod).toBeDefined();
      expect(console.log).toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
      EXAMPLE_ASSERTIONS[name]?.(mod);
    },
    EXAMPLE_TIMEOUT_MS,
  );
});
