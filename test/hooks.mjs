import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
const ROOT = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const ts = require(path.join(ROOT, 'node_modules/typescript/lib/typescript.js'))
const PKG = {
  '@wyrm/agent-core': 'packages/agent',
  '@wyrm/coding-agent': 'packages/coding-agent',
  '@wyrm/ai': 'packages/ai',
  '@wyrm/mcp': 'packages/mcp',
  '@wyrm/schema': 'packages/schema',
  '@wyrm/tui': 'packages/tui',
  '@wyrm/telemetry': 'packages/telemetry',
}
function srcFor(spec) {
  for (const [name, dir] of Object.entries(PKG)) {
    if (spec === name) return path.join(ROOT, dir, 'src/index.ts')
    if (spec.startsWith(name + '/')) {
      let sub = spec.slice(name.length + 1)
      if (sub === 'package.json') return null
      if (sub === 'runtime') sub = 'runtime/index'
      const base = path.join(ROOT, dir, 'src', sub)
      for (const ext of ['.ts', '.js', '.mjs', '/index.ts', '/index.js']) {
        const f = base + ext
        if (fs.existsSync(f)) return f
      }
      return base + '.ts'
    }
  }
  return null
}
export async function resolve(spec, ctx, next) {
  const mapped = srcFor(spec)
  if (mapped) return next(pathToFileURL(mapped).href, ctx)
  if ((spec.startsWith('./') || spec.startsWith('../')) && spec.endsWith('.js') && ctx.parentURL) {
    const parent = fileURLToPath(ctx.parentURL)
    const cand = path.resolve(path.dirname(parent), spec.slice(0, -3) + '.ts')
    if (fs.existsSync(cand)) return next(pathToFileURL(cand).href, ctx)
  }
  return next(spec, ctx)
}
export async function load(url, ctx, next) {
  if (url.endsWith('.ts')) {
    const file = fileURLToPath(url)
    const src = fs.readFileSync(file, 'utf8')
    const out = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2023,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        rewriteRelativeImportExtensions: true,
        allowImportingTsExtensions: true,
      },
      fileName: file,
    })
    return { format: 'module', source: out.outputText, shortCircuit: true }
  }
  return next(url, ctx)
}