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
    // Three events are delivered (submitted, approved, completed) + one forged request is rejected.
    expect(r.verifiedCount).toBeGreaterThanOrEqual(1);
    expect(r.rejectedCount).toBe(1);
  },
  'conditional-chain': (mod) => {
    type Preview = { levelCount: number; conditionsApplied: string[] };
    const r = mod['result'] as { standard: Preview; over25k: Preview; over100k: Preview; trusted: Preview };
    expect(r.standard.levelCount).toBe(2); // Manager + Finance, no conditions
    expect(r.over25k.levelCount).toBe(3);  // + CFO
    expect(r.over100k.levelCount).toBe(4); // + CFO + Board
    expect(r.trusted.levelCount).toBe(2);  // Finance skipped, CFO added
  },
};

describe('examples', () => {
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
