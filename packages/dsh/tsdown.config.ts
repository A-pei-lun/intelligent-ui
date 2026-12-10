import { defineConfig } from 'tsdown'
import { readFile } from 'node:fs/promises'
import { transform } from 'lightningcss'
import { createRequire } from 'node:module'
import manifest from './package.json' with { type: 'json' }

const require = createRequire(import.meta.url)
const core = /^@a-pei-lun\/intelligent-ui-core(?:\/|$)/u

const hostExternals = [
  ...Object.keys(manifest.dependencies),
  ...Object.keys(manifest.peerDependencies),
]

// The Web shell seeds these identities in its module table.
const platformModules = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
  'zod', '@tanstack/react-virtual', '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]
const isClientExternal = (specifier: string) =>
  platformModules.includes(specifier.replace(/\/client$/u, ''))

const entryFileNames = (entry: string, declaration: string) =>
  ({ name }: { name: string }) => name.endsWith('.d') ? 'types/' + declaration + '.d.ts' : entry + '.js'

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    platform: 'node',
    format: 'esm',
    outDir: 'lib',
    clean: false,
    dts: { eager: true },
    deps: { neverBundle: hostExternals, alwaysBundle: [core] },
    outputOptions: {
      entryFileNames: entryFileNames('index', 'index'),
      comments: { legal: true, jsdoc: false },
    },
  },
  {
    entry: { spec: 'src/spec/index.ts' },
    platform: 'neutral',
    format: 'esm',
    outDir: 'lib',
    clean: false,
    dts: { eager: true },
    deps: { neverBundle: ['zod'], alwaysBundle: [core] },
    outputOptions: { entryFileNames: entryFileNames('spec', 'spec/index') },
  },
  {
    entry: { client: 'src/client/index.ts' },
    platform: 'browser',
    target: 'es2024',
    format: 'cjs',
    outDir: 'lib',
    clean: false,
    dts: false,
    fixedExtension: false,
    plugins: [{
      name: 'intelligent-ui-inline-css',
      resolveId(source) {
        if (source === '@a-pei-lun/intelligent-ui-core/styles.css?inline') {
          return require.resolve(source.slice(0, -'?inline'.length)) + '?inline'
        }
      },
      async load(id) {
        if (!id.endsWith('.css?inline')) return
        const filename = id.slice(0, -'?inline'.length)
        const { code } = transform({ filename, code: await readFile(filename), minify: true })
        return { code: 'export default ' + JSON.stringify(code.toString()), moduleType: 'js' }
      },
    }, {
      name: 'intelligent-ui-shared-zod',
      resolveId(source) {
        if (source === 'zod/v4') return { id: 'zod', external: true }
      },
    }],
    deps: {
      onlyBundle: ['@openuidev/lang-core'],
      neverBundle: isClientExternal,
      alwaysBundle: (specifier) => !isClientExternal(specifier),
    },
    outputOptions: {
      entryFileNames: entryFileNames('client', 'client/index'),
      comments: { legal: true, annotation: false, jsdoc: false },
      banner: 'window.__ModuleLoader__.load({ id: ' + JSON.stringify(manifest.name) + ', factory: (require) => {',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
  {
    // The browser wrapper uses CommonJS, while the public types describe its ESM source.
    entry: { client: 'src/client/index.ts' },
    platform: 'browser',
    format: 'esm',
    outDir: 'lib',
    clean: false,
    dts: { eager: true, emitDtsOnly: true },
    deps: { alwaysBundle: [core] },
    outputOptions: { entryFileNames: entryFileNames('client', 'client/index') },
  },
])
