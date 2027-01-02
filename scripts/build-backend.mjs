#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'packages', 'coding-agent', 'dist')
const entry = path.join(dist, 'core', 'workbench', 'http.mjs')
const outfile = path.join(dist, 'core', 'workbench', 'http.bundle.mjs')
if (!fs.existsSync(entry)) throw new Error('缺少后台构建产物，请先运行 node scripts/build.mjs')

// These modules resolve assets or plugin entrypoints relative to their own
// file location. Keep them as normal files and import them relative to the
// bundle output so the packaged app never embeds a build-machine absolute path.
const externalFiles = new Set([
  path.join(dist, 'core', 'env', 'bridge-manager.mjs'),
  path.join(dist, 'core', 'env', 'local-provider.mjs'),
  path.join(dist, 'core', 'extensions', 'loader.js'),
])
const externalPackages = [
  'jiti',
  'jiti/*',
  'typescript',
  'electron',
  '@silvia-odwyer/photon-node',
  '@resvg/resvg-js',
  'node-pty',
  '@lydell/node-pty',
]

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: false,
  minify: false,
  banner: { js: "import { createRequire as __wyrmCreateRequire } from 'node:module'; const require = __wyrmCreateRequire(import.meta.url);" },
  external: externalPackages,
  plugins: [{
    name: 'keep-path-sensitive-modules',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (!args.path.startsWith('.') && !path.isAbsolute(args.path)) return
        const resolved = path.resolve(args.resolveDir, args.path)
        if (externalFiles.has(resolved)) {
          const relative = path.relative(path.dirname(outfile), resolved).split(path.sep).join('/')
          return { path: relative.startsWith('.') ? relative : './' + relative, external: true }
        }
      })
    },
  }],
})
console.log('Backend bundle:', path.relative(root, outfile), fs.statSync(outfile).size + ' bytes')
