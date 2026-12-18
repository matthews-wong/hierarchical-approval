import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const PACKAGE_NAME = 'hierarchical-approval';
const MIN_SCANNED_IMPORTS = 20;

// Subpath -> source module, mirroring package.json `exports` / tsup `entry`.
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

function readmeImports(): ReadmeImport[] {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const found: ReadmeImport[] = [];
  for (const match of readme.matchAll(IMPORT_STATEMENT)) {
    const names = (match[2] ?? '')
      .split(',')
      .map(
        (part) =>
          part
            .trim()
            .replace(/^type\s+/, '')
            .split(/\s+as\s+/)[0] ?? '',
      )
      .filter((name) => name.length > 0);
    for (const name of names) {
      found.push({ subpath: match[3] ?? '', name, typeOnly: match[1] !== undefined });
    }
  }
  return found;
}

describe('README imports', () => {
  const imports = readmeImports();

  it('scans a meaningful number of documented imports', () => {
    expect(imports.length).toBeGreaterThanOrEqual(MIN_SCANNED_IMPORTS);
  });

  it('only imports from subpaths that are published entry points', () => {
    const unknown = [...new Set(imports.map((i) => i.subpath))].filter((s) => !(s in ENTRY_POINTS));
    expect(unknown).toEqual([]);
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
