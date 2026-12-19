import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const PACKAGE_NAME = 'hierarchical-approval';
const MIN_SCANNED_IMPORTS = 20;

// Subpath -> source module; kept in step with package.json `exports` by the test below.
const ENTRY_POINTS: Readonly<Record<string, string>> = {
  '': 'src/index.ts',
  'adapters/memory': 'src/adapters/MemoryAdapter.ts',
  'adapters/postgres': 'src/adapters/PostgresAdapter.ts',
  testing: 'src/testing/ApprovalTestKit.ts',
  nestjs: 'src/nestjs/index.ts',
  'plugins/audit': 'src/plugins/audit/index.ts',
  'plugins/metrics': 'src/plugins/metrics/index.ts',
  'plugins/notify': 'src/plugins/notify/index.ts',
  'plugins/resilience': 'src/plugins/resilience/index.ts',
  'plugins/scheduler': 'src/plugins/scheduler/index.ts',
  'plugins/tracing': 'src/plugins/tracing/index.ts',
  'plugins/webhook': 'src/plugins/webhook/index.ts',
};

const IMPORT_STATEMENT = new RegExp(
  `import\\s+(type\\s+)?\\{([^}]*)\\}\\s+from\\s+'${PACKAGE_NAME}(?:/([\\w/-]+))?'`,
  'g',
);

interface ReadmeImport {
  readonly subpath: string;
  readonly name: string;
  readonly typeOnly: boolean;
}

function parseImports(markdown: string): ReadmeImport[] {
  const found: ReadmeImport[] = [];
  for (const match of markdown.matchAll(IMPORT_STATEMENT)) {
    const statementTypeOnly = match[1] !== undefined;
    for (const part of (match[2] ?? '').split(',')) {
      const specifier = part.trim();
      const name = specifier.replace(/^type\s+/, '').split(/\s+as\s+/)[0] ?? '';
      if (name.length === 0) continue;
      found.push({
        subpath: match[3] ?? '',
        name,
        typeOnly: statementTypeOnly || /^type\s+/.test(specifier),
      });
    }
  }
  return found;
}

function publishedSubpaths(): string[] {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    exports: Record<string, unknown>;
  };
  return Object.keys(manifest.exports).map((key) => key.replace(/^\.\/?/, ''));
}

describe('parseImports', () => {
  it('tracks the type modifier per specifier, not only per statement', () => {
    const sample = [
      "import { type Foo, bar as baz } from 'hierarchical-approval';",
      "import type { Qux } from 'hierarchical-approval/testing';",
    ].join('\n');
    expect(parseImports(sample)).toEqual([
      { subpath: '', name: 'Foo', typeOnly: true },
      { subpath: '', name: 'bar', typeOnly: false },
      { subpath: 'testing', name: 'Qux', typeOnly: true },
    ]);
  });
});

describe('README imports', () => {
  const imports = parseImports(readFileSync(join(ROOT, 'README.md'), 'utf8'));

  it('scans a meaningful number of documented imports', () => {
    expect(imports.length).toBeGreaterThanOrEqual(MIN_SCANNED_IMPORTS);
  });

  it('only imports from subpaths that are published entry points', () => {
    const published = publishedSubpaths();
    const unknown = [...new Set(imports.map((i) => i.subpath))].filter(
      (s) => !published.includes(s),
    );
    expect(unknown).toEqual([]);
  });

  it('maps every published entry point to a source module', () => {
    const published = publishedSubpaths();
    expect(published.filter((s) => !(s in ENTRY_POINTS))).toEqual([]);
  });

  it('every documented value import is exported at runtime', async () => {
    const missing: string[] = [];
    for (const { subpath, name, typeOnly } of imports) {
      const source = ENTRY_POINTS[subpath];
      if (typeOnly || source === undefined) continue;
      const mod = (await import(join(ROOT, source))) as Record<string, unknown>;
      if (!(name in mod)) missing.push(`${name} from '${subpath || PACKAGE_NAME}'`);
    }
    expect(missing).toEqual([]);
  });

  it('every documented type import is declared by the main entry or its types', () => {
    // `export type * from './types/index.js'` hides the names, so scan the type sources too.
    const typesDir = join(ROOT, 'src', 'types');
    const barrel = [
      readFileSync(join(ROOT, ENTRY_POINTS['']!), 'utf8'),
      ...readdirSync(typesDir).map((file) => readFileSync(join(typesDir, file), 'utf8')),
    ].join('\n');
    const missing = imports
      .filter((i) => i.typeOnly && i.subpath === '')
      .filter((i) => !new RegExp(`\\b${i.name}\\b`).test(barrel))
      .map((i) => i.name);
    expect(missing).toEqual([]);
  });
});
