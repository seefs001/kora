#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const WB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const filter = process.argv.slice(2).filter(a => !a.startsWith('-'))
const files = []

for (const dir of readdirSync(WB_ROOT).sort()) {
  if (dir.startsWith('_')) continue
  if (filter.length > 0 && !filter.includes(dir)) continue
  const testDir = join(WB_ROOT, dir, 'test')
  if (!existsSync(testDir) || !statSync(testDir).isDirectory()) continue
  for (const f of readdirSync(testDir).sort()) {
    if (/\.test\.(m?js|cjs)$/.test(f)) files.push(join(testDir, f))
  }
}

console.log(`test-workbench: running ${files.length} test file(s)...`)
const res = spawnSync(process.execPath, ['--test', ...files], {
  cwd: resolve(WB_ROOT, '..'),
  stdio: 'inherit',
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
})
process.exit(res.status ?? 1)
