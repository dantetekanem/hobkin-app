// Build the screen before reviewing the folder. This does not register it or start a host.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const [source, ...extra] = process.argv.slice(2)
if (!source || extra.length) throw Error('Give one integration folder containing window.tsx.')
const folder = resolve(source)
const entry = join(import.meta.dirname, 'reviewed-window-entry.js')
const commands = '@/integration/commands.ts'
const root = resolve(import.meta.dirname, '..')
const output = await build({
  root, configFile: false, envDir: false, publicDir: false,
  css: { postcss: { plugins: [] } },
  oxc: { jsx: { development: false } },
  define: { 'process.env.NODE_ENV': '"production"' },
  resolve: { dedupe: ['react', 'react-dom'], alias: { '#shared': join(root, 'shared') } },
  plugins: [{
    name: 'reviewed-window', enforce: 'pre',
    resolveId(id) { if (id === entry || id === commands) return `\0${id}` },
    load(id) {
      if (id === `\0${commands}`) return `export const runnerFor = () => () => async (name, args = {}) => {
        const response = await fetch(location.href, { method: 'POST', body: JSON.stringify({name, args}), credentials: 'omit' });
        if (!response.ok) throw Error('Integration command failed: ' + response.status);
        return (await response.json()).value;
      }`
      if (id === `\0${entry}`) return `import part from ${JSON.stringify(join(folder, 'window.tsx'))};
        import {createRoot} from 'react-dom/client'; import {createElement} from 'react';
        const screen = part.screens.find(screen => screen.id === decodeURIComponent(location.hash.slice(1)));
        if (screen) createRoot(document.body.appendChild(document.createElement('div'))).render(createElement(screen.component));`
    },
  }],
  build: { write: false, minify: true, lib: { entry, name: 'ReviewedWindow', formats: ['iife'], fileName: () => 'window.js', cssFileName: 'window' } },
})
if ('close' in output) throw Error('Expected a one-shot window build.')
const files = (Array.isArray(output) ? output : [output]).flatMap(result => result.output)
const target = join(folder, 'reviewed-window')
// A fresh directory avoids following an existing output link or overwriting reviewed bytes.
mkdirSync(target)
for (const file of files) {
  if (file.fileName !== 'window.js' && file.fileName !== 'window.css') throw Error('Unexpected window asset: ' + file.fileName)
  writeFileSync(join(target, file.fileName), file.type === 'chunk' ? file.code : file.source, { flag: 'wx' })
}
