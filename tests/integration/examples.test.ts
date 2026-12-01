import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const EXAMPLES_DIR = join(process.cwd(), 'examples');
const MIN_EXAMPLES = 6;

const exampleNames = readdirSync(EXAMPLES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

describe('examples', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('finds every shipped example', () => {
    expect(exampleNames.length).toBeGreaterThanOrEqual(MIN_EXAMPLES);
  });

  // Each script throws on a failed assertion of its own, so a clean import
  // means the example still matches the current API.
  it.each(exampleNames)('%s runs to completion', async (name) => {
    const entry = pathToFileURL(join(EXAMPLES_DIR, name, 'index.mjs')).href;
    await expect(import(/* @vite-ignore */ entry)).resolves.toBeDefined();
    expect(console.log).toHaveBeenCalled();
  });
});
