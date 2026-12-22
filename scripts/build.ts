import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packagesRoot = join(repoRoot, 'packages');
const availablePackages = readdirSync(packagesRoot, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();

function selectedPackages(): string[] {
  const index = process.argv.indexOf('--package');
  if (index < 0) return availablePackages;
  const packageName = process.argv[index + 1];
  if (!packageName || !availablePackages.includes(packageName)) {
    throw new Error(`Unknown package ${JSON.stringify(packageName)}. Available: ${availablePackages.join(', ')}`);
  }
  return [packageName];
}

function sourceEntries(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts'))
    .map(entry => join(entry.parentPath, entry.name))
    .sort();
}

async function buildEntry(packageRoot: string, entry: string): Promise<void> {
  const sourceRoot = join(packageRoot, 'src');
  const sourceRelative = relative(sourceRoot, entry);
  // The packed fixture's lifecycle filename is part of its published contract.
  const outputRelative = sourceRelative.replace(/\.ts$/, sourceRelative === 'postinstall.ts' ? '.mjs' : '.js');
  const outputPath = join(packageRoot, 'dist', outputRelative);
  mkdirSync(dirname(outputPath), { recursive: true });

  const result = await Bun.build({
    entrypoints: [entry],
    root: repoRoot,
    outdir: dirname(outputPath),
    naming: basename(outputPath),
    target: 'node',
    format: 'esm',
    packages: 'external',
    minify: false,
    sourcemap: 'none',
  });
  if (!result.success) {
    throw new Error(`Failed to build ${entry}:\n${result.logs.map(log => log.toString()).join('\n')}`);
  }

  const source = readFileSync(entry, 'utf8');
  if (source.startsWith('#!')) {
    const shebang = source.split(/\r?\n/, 1)[0];
    const compiled = readFileSync(outputPath, 'utf8');
    if (!compiled.startsWith(shebang)) writeFileSync(outputPath, `${shebang}\n${compiled}`);
    // demo-addon is launched directly by Core, without an explicit interpreter.
    chmodSync(outputPath, 0o755);
  }
}

export async function buildPackages(packageNames: string[]): Promise<void> {
  for (const packageName of packageNames) {
    const packageRoot = join(packagesRoot, packageName);
    const dist = join(packageRoot, 'dist');
    rmSync(dist, { recursive: true, force: true });
    mkdirSync(dist, { recursive: true });

    const entries = sourceEntries(join(packageRoot, 'src'));
    for (const entry of entries) await buildEntry(packageRoot, entry);

    const assets = join(packageRoot, 'assets');
    if (existsSync(assets)) cpSync(assets, dist, { recursive: true });
    writeFileSync(join(dist, 'package.json'), `${JSON.stringify({ private: true, type: 'module' }, null, 2)}\n`);
    console.log(`built ${packageName}: ${entries.length} TypeScript ${entries.length === 1 ? 'entry' : 'entries'}`);
  }
}

if (import.meta.main) {
  // Bun includes cwd-relative source comments; normalize package and root invocations.
  process.chdir(repoRoot);
  const selected = selectedPackages();
  await buildPackages(selected);
  const output = selected.map(name => join('packages', name, 'dist').split(sep).join('/'));
  console.log(`Bun.build completed for ${output.join(', ')}`);
}
