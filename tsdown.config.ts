import { defineConfig } from 'tsdown'
import { readFile } from 'node:fs/promises'
import { transform } from 'lightningcss'
import manifest from './package.json' with { type: 'json' }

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

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    platform: 'node',
    format: 'esm',
    outDir: 'lib',
    clean: false,
    dts: false,
    deps: { neverBundle: hostExternals },
    outputOptions: { entryFileNames: 'index.js' },
  },
  {
    entry: { spec: 'src/spec/index.ts' },
    platform: 'neutral',
    format: 'esm',
    outDir: 'lib',
    clean: false,
    dts: false,
    deps: { neverBundle: ['zod'] },
    outputOptions: { entryFileNames: 'spec.js' },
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
      entryFileNames: 'client.js',
      comments: { legal: true, annotation: false, jsdoc: false },
      banner: 'window.__ModuleLoader__.load({ id: ' + JSON.stringify(manifest.name) + ', factory: (require) => {',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
])
