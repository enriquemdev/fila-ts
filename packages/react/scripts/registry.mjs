#!/usr/bin/env node
// Upgrade path for the shadcn primitives in src/ui (WP1.4 review I7). See README "Updating the primitives".
//
//   node scripts/registry.mjs diff            fresh registry download vs the saved baseline (upstream changes)
//   node scripts/registry.mjs local [item…]   saved baseline vs src/ui (our edits; both sides normalized)
//   node scripts/registry.mjs update          overwrite the baseline with a fresh download
//
// `diff` exits 1 when upstream changed, so it can run in CI as a reminder. No dependencies besides
// git (for `git diff --no-index`) and the workspace's Biome (to normalize formatting in `local`).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { namespaceTokens } from './fila-tokens.mjs';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(pkg, '../..');
const baselineDir = join(pkg, 'registry-baseline');
const manifestPath = join(baselineDir, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const itemPath = (name) => join(baselineDir, manifest.style, `${name}.json`);

async function fetchItem(name) {
  const url = manifest.source.replace('{style}', manifest.style).replace('{name}', name);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

async function fetchAll() {
  const names = Object.keys(manifest.items);
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await fetchItem(name)])),
  );
}

const readBaseline = (name) => JSON.parse(readFileSync(itemPath(name), 'utf8'));

/** The fields that matter for an upgrade: files (by path) and dependencies. */
function summary(item) {
  return {
    dependencies: item.dependencies ?? [],
    registryDependencies: item.registryDependencies ?? [],
    files: Object.fromEntries((item.files ?? []).map((f) => [f.path, f.content ?? ''])),
  };
}

function writeTree(root, items) {
  for (const [name, item] of Object.entries(items)) {
    const { dependencies, registryDependencies, files } = summary(item);
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, name, path.split('/').at(-1));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    writeFileSync(
      join(root, name, 'dependencies.txt'),
      `dependencies: ${dependencies.join(' ')}\nregistryDependencies: ${registryDependencies.join(' ')}\n`,
    );
  }
}

function gitDiff(a, b) {
  const result = spawnSync('git', ['diff', '--no-index', '--color=auto', '--', a, b], {
    stdio: 'inherit',
  });
  return result.status === 0;
}

/** Normalizes a TS(X) source the way src/ui is kept: Biome format + safe fixes + import order. */
function normalize(content, fileName) {
  const stdinPath = join('packages/react/src/ui', fileName);
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'biome',
      'check',
      '--write',
      '--linter-enabled=false',
      `--stdin-file-path=${stdinPath}`,
    ],
    { cwd: repo, input: content, encoding: 'utf8' },
  );
  return result.status === 0 && result.stdout ? result.stdout : content;
}

/**
 * What `shadcn add` does to a registry item for this package (lucide icons, RTL on): import aliases
 * → relative `.tsx`/`.ts` specifiers, `IconPlaceholder` → the lucide icon, and the style markers
 * resolved. So `local` shows only our own edits.
 */
function asShadcnAdd(content) {
  // WP2.11: plus the `--fila-*` token namespace (scripts/fila-tokens.mjs), applied to src/ too.
  return namespaceTokens(asShadcnAddRaw(content));
}

function asShadcnAddRaw(content) {
  return content
    .replaceAll(/["']@\/registry\/[\w-]+\/ui\/([\w-]+)["']/g, "'./$1.tsx'")
    .replaceAll(/["']@\/registry\/[\w-]+\/hooks\/([\w-]+)["']/g, "'./$1.ts'")
    .replace(/^import \{ IconPlaceholder \} from .*\n/m, '')
    .replaceAll(/<IconPlaceholder\b([^>]*?)\/>/gs, (_, attrs) => {
      const icon = /lucide="(\w+)"/.exec(attrs)?.[1] ?? 'IconPlaceholder';
      const rest = attrs.replaceAll(/\s*(lucide|tabler|hugeicons|phosphor|remixicon)="[^"]*"/g, '');
      return `<${icon}${rest} />`;
    })
    .replaceAll('cn-font-heading', 'font-heading')
    .replaceAll('cn-rtl-flip', 'rtl:rotate-180');
}

/** Joins a primitive's local modules (component + split-out variants/context) into one source. */
function joinModules(sources) {
  return sources
    .map((source, i) => (i === 0 ? source : source.replace(/^(['"])use client\1;?\n/, '')))
    .join('\n');
}

async function diff() {
  const tmp = mkdtempSync(join(tmpdir(), 'fila-registry-'));
  try {
    const fresh = await fetchAll();
    const baseline = Object.fromEntries(
      Object.keys(manifest.items).map((n) => [n, readBaseline(n)]),
    );
    writeTree(join(tmp, 'baseline'), baseline);
    writeTree(join(tmp, 'fresh'), fresh);
    process.chdir(tmp);
    const same = gitDiff('baseline', 'fresh');
    console.log(
      same
        ? `No upstream changes since the baseline (${manifest.style}, shadcn ${manifest.shadcn}, ${manifest.fetchedAt}).`
        : '\nUpstream changed (above: baseline → fresh). Port the changes to src/ui, then run `update`.',
    );
    return same ? 0 : 1;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function local(names) {
  const tmp = mkdtempSync(join(tmpdir(), 'fila-registry-'));
  try {
    for (const name of names.length ? names : Object.keys(manifest.items)) {
      const files = manifest.items[name];
      if (!files) throw new Error(`Unknown item "${name}" (see registry-baseline/manifest.json)`);
      const upstream = Object.values(summary(readBaseline(name)).files).join('\n');
      const ours = joinModules(files.map((f) => readFileSync(join(pkg, f), 'utf8')));
      mkdirSync(join(tmp, 'registry'), { recursive: true });
      mkdirSync(join(tmp, 'src'), { recursive: true });
      const ext = files[0].endsWith('.ts') ? 'ts' : 'tsx';
      writeFileSync(
        join(tmp, 'registry', `${name}.${ext}`),
        normalize(asShadcnAdd(upstream), `${name}.${ext}`),
      );
      writeFileSync(join(tmp, 'src', `${name}.${ext}`), normalize(ours, `${name}.${ext}`));
    }
    process.chdir(tmp);
    gitDiff('registry', 'src');
    console.log(
      '\nAbove: baseline (as `shadcn add` would write it, Biome-normalized) → src/ui. Every functional',
      'change should carry a `// fila-ts:` comment; moved code (variants, contexts) shows as removed.',
    );
    return 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function update() {
  const fresh = await fetchAll();
  mkdirSync(join(baselineDir, manifest.style), { recursive: true });
  for (const [name, item] of Object.entries(fresh)) {
    writeFileSync(itemPath(name), `${JSON.stringify(item, null, 2)}\n`);
  }
  const version = execFileSync('pnpm', ['view', 'shadcn', 'version'], { encoding: 'utf8' }).trim();
  const next = { ...manifest, shadcn: version, fetchedAt: new Date().toISOString().slice(0, 10) };
  writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
  spawnSync('pnpm', ['exec', 'biome', 'format', '--write', relative(repo, baselineDir)], {
    cwd: repo,
    stdio: 'inherit',
  });
  console.log(`Baseline updated: ${manifest.style}, shadcn ${version}.`);
  return 0;
}

const [command, ...args] = process.argv.slice(2);
const commands = { diff, local: () => local(args), update };
if (!(command in commands)) {
  console.error('Usage: node scripts/registry.mjs <diff | local [item…] | update>');
  process.exit(2);
}
process.exitCode = await commands[command]();
