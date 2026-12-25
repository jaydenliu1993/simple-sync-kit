import fs from 'node:fs';
import path from 'node:path';
import { build } from 'tsup';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'dist');

const INTERNAL_MAP = {
  '@simple-sync-kit/core': 'core',
  '@simple-sync-kit/node': 'node',
  '@simple-sync-kit/worker': 'worker',
  '@simple-sync-kit/react-headless': 'react-headless',
  '@simple-sync-kit/react-ui': 'react-ui',
};

const EXTERNAL_PACKAGES = [
  'pako',
  'qrcode',
  'jsqr',
  'react',
  'react-dom',
  'react/jsx-runtime',
  'lucide-react',
];

function makeRewritePlugin(ext) {
  return {
    name: `rewrite-internal-${ext}`,
    setup(buildApi) {
      buildApi.onResolve({ filter: /^@simple-sync-kit\// }, (args) => {
        const mapped = INTERNAL_MAP[args.path];
        if (!mapped) return null;
        return { path: `./${mapped}.${ext}`, external: true };
      });
    },
  };
}

const ENTRIES = [
  { name: 'core', entry: 'packages/core/src/index.ts', platform: 'neutral', dts: true },
  { name: 'node', entry: 'packages/node/src/index.ts', platform: 'node', dts: true },
  { name: 'worker', entry: 'packages/worker/src/index.ts', platform: 'neutral', dts: true },
  { name: 'react-headless', entry: 'packages/react-headless/src/index.ts', platform: 'browser', dts: true },
  { name: 'react-ui', entry: 'packages/react-ui/src/index.ts', platform: 'browser', dts: true },
];

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const item of ENTRIES) {
  // 1. ESM (.mjs) + .d.ts
  await build({
    entry: { [item.name]: item.entry },
    outDir: OUT_DIR,
    format: ['esm'],
    outExtension: () => ({ js: '.mjs' }),
    dts: item.dts
      ? {
          resolve: false,
          compilerOptions: {
            composite: false,
            incremental: false,
          },
        }
      : false,
    platform: item.platform,
    target: 'es2022',
    sourcemap: false,
    clean: false,
    splitting: false,
    treeshake: true,
    external: [...EXTERNAL_PACKAGES, /^node:/],
    esbuildPlugins: [makeRewritePlugin('mjs')],
    tsconfig: path.join(ROOT, 'tsconfig.typecheck.json'),
    silent: false,
  });

  // 2. CJS (.cjs)
  await build({
    entry: { [item.name]: item.entry },
    outDir: OUT_DIR,
    format: ['cjs'],
    outExtension: () => ({ js: '.cjs' }),
    dts: false,
    platform: item.platform,
    target: 'es2022',
    sourcemap: false,
    clean: false,
    splitting: false,
    treeshake: true,
    external: [...EXTERNAL_PACKAGES, /^node:/],
    esbuildPlugins: [makeRewritePlugin('cjs')],
    tsconfig: path.join(ROOT, 'tsconfig.typecheck.json'),
    silent: false,
  });
}

// Post-process generated .d.ts / .d.mts so internal workspace imports resolve via relative sibling types
for (const file of fs.readdirSync(OUT_DIR)) {
  if (!file.endsWith('.d.ts') && !file.endsWith('.d.mts')) continue;
  const full = path.join(OUT_DIR, file);
  let text = fs.readFileSync(full, 'utf8');
  for (const [pkg, local] of Object.entries(INTERNAL_MAP)) {
    text = text.replaceAll(`'${pkg}'`, `'./${local}'`).replaceAll(`"${pkg}"`, `"./${local}"`);
  }
  fs.writeFileSync(full, text, 'utf8');
}

// Normalize .d.mts -> .d.ts so every entry exposes <name>.d.ts cleanly
for (const item of ENTRIES) {
  const dmts = path.join(OUT_DIR, `${item.name}.d.mts`);
  const dts = path.join(OUT_DIR, `${item.name}.d.ts`);
  if (fs.existsSync(dmts)) {
    fs.renameSync(dmts, dts);
  }
}

console.log('Built consumer dist files:', fs.readdirSync(OUT_DIR).sort());
