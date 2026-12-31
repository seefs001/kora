#!/usr/bin/env node
/**
 * Rebuild or verify (`--check`) minified web client bundles under `workbench/<dir>/`.
 * Uses monorepo root `esbuild` for standard `src/client*.js` entries and delegates the
 * 5 custom-bundled packages (`event-router`, `herdr`, `message-actions`, `paseo-hub`, `task-board`)
 * to their own `scripts/build-client.mjs`.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transform } from './esbuild.mjs'

const WB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT_SRC_RE = /^client(?:\.[A-Za-z0-9_-]+)?\.js$/
const CUSTOM_BUILDS = new Set(['event-router', 'herdr', 'message-actions', 'paseo-hub', 'task-board'])

const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const pkgIdx = args.indexOf('--pkg')
const targetPkg = pkgIdx >= 0 ? args[pkgIdx + 1] : null

const dirs = readdirSync(WB_ROOT)
  .filter(d => !d.startsWith('_') && statSync(join(WB_ROOT, d)).isDirectory())
  .filter(d => !targetPkg || d === targetPkg)
  .sort()

let stale = []
let builtCount = 0

for (const dir of dirs) {
  const pkgDir = join(WB_ROOT, dir)
  const pkgPath = join(pkgDir, 'package.json')
  if (!existsSync(pkgPath)) continue
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))

  if (CUSTOM_BUILDS.has(dir)) {
    const script = join(pkgDir, 'scripts/build-client.mjs')
    if (existsSync(script)) {
      const cmdArgs = checkOnly ? [script, '--check'] : [script]
      const res = spawnSync(process.execPath, cmdArgs, { cwd: pkgDir, stdio: 'inherit' })
      if (res.status !== 0) {
        if (checkOnly) stale.push(`workbench/${dir} (custom build stale)`)
        else process.exit(res.status ?? 1)
      }
      builtCount += 1
    }
    continue
  }

  const srcDir = join(pkgDir, 'src')
  if (!existsSync(srcDir) || !statSync(srcDir).isDirectory()) continue
  const clientExport = typeof pkg?.exports?.['./client'] === 'string'
    ? pkg.exports['./client']
    : pkg?.exports?.['./client']?.default
  if (!clientExport) continue
  const outDir = resolve(pkgDir, dirname(clientExport))

  for (const file of readdirSync(srcDir).sort()) {
    if (!CLIENT_SRC_RE.test(file)) continue
    const srcPath = join(srcDir, file)
    const outPath = join(outDir, file)
    const raw = readFileSync(srcPath, 'utf8')
    const { code } = await transform(raw, {
      loader: 'js',
      minify: true,
      target: 'es2022',
      charset: 'utf8',
      legalComments: 'none',
    })
    if (checkOnly) {
      const current = existsSync(outPath) ? readFileSync(outPath, 'utf8') : null
      if (current !== code) stale.push(`workbench/${dir}/${file}`)
    } else {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(outPath, code)
    }
    builtCount += 1
  }
}

if (stale.length > 0) {
  console.error(`build-workbench --check: ${stale.length} stale bundle(s):\n` + stale.map(s => `  - ${s}`).join('\n'))
  process.exit(1)
}
console.log(`build-workbench: ${checkOnly ? 'verified' : 'built'} ${builtCount} client artifact(s).`)
