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
      await expect(import(/* @vite-ignore */ entry)).resolves.toBeDefined();
      expect(console.log).toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    },
    EXAMPLE_TIMEOUT_MS,
  );
});
