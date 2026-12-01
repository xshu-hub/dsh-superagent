import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

await build({
  stdin: {
    contents: `import { createClient } from './src/client/index.js';
      window.__ModuleLoader__.load({ id: '@local/dsh-superagent', factory: createClient });`,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    sourcefile: 'client-entry.js',
  },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  legalComments: 'inline',
  outfile: fileURLToPath(new URL('../dist/client.js', import.meta.url)),
})
