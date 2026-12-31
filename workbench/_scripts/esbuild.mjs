import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function parseVersion(dirName) {
  const raw = dirName.slice('esbuild@'.length).split('_')[0]
  return raw.split('.').map(part => Number.parseInt(part, 10) || 0)
}

function compareVersions(a, b) {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return a.localeCompare(b)
}

export function resolveEsbuildPath() {
  const anchors = [
    join(REPO_ROOT, 'package.json'),
    join(REPO_ROOT, 'packages/boot/hmr/package.json'),
    join(REPO_ROOT, 'vendor/hmr/package.json'),
    join(REPO_ROOT, 'node_modules/.pnpm/node_modules/_anchor.cjs'),
  ]
  for (const anchor of anchors) {
    if (!anchor.endsWith('_anchor.cjs') && !existsSync(anchor)) continue
    try {
      return createRequire(anchor).resolve('esbuild')
    } catch {}
  }

  const pnpmDir = join(REPO_ROOT, 'node_modules/.pnpm')
  if (existsSync(pnpmDir)) {
    const match = readdirSync(pnpmDir)
      .filter(d => d.startsWith('esbuild@'))
      .sort(compareVersions)
      .pop()
    if (match) {
      try {
        return createRequire(join(pnpmDir, match, 'node_modules/_anchor.cjs')).resolve('esbuild')
      } catch {
        const mainPath = join(pnpmDir, match, 'node_modules/esbuild/lib/main.js')
        if (existsSync(mainPath)) return mainPath
      }
    }
  }

  throw new Error('esbuild not found in workspace node_modules')
}

const esbuild = await import(pathToFileURL(resolveEsbuildPath()).href)
const api = esbuild.build ? esbuild : esbuild.default

export const { build, transform } = api
export default api
