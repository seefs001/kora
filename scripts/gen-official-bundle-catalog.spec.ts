/** Offline Official catalog ownership, completeness, and freshness checks. */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CONNECTOR_BUNDLES, ON_DEMAND_BUNDLES } from '../packages/util/official-bundles/src/index.ts'
import { generateOfficialBundleCatalog, renderOfficialBundleCatalog, syncOfficialBundleCatalog } from './gen-official-bundle-catalog.ts'

import { SHIPPED_LOCALE_IDS } from './shipped-locales.ts'

const roots: string[] = []
const output = 'packages/util/official-bundles/src/catalog.generated.ts'
const FIXTURE_ON_DEMAND = ['@deepseek-ai/dsh-fixture-agent'] as const
const FIXTURE_CONNECTORS = ['@deepseek-ai/dsh-fixture-connector'] as const

function write(root: string, path: string, content: unknown): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), typeof content === 'string' ? content : `${JSON.stringify(content)}\n`)
}

function directory(name: string): string { return `packages/subagent/${name.slice('@deepseek-ai/dsh-'.length)}` }

function fixture(names: readonly string[] = [...FIXTURE_ON_DEMAND, ...FIXTURE_CONNECTORS]): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-official-catalog-'))
  roots.push(root)
  write(root, 'apps/cli/package.json', { name: '@deepseek-ai/dsh' })
  for (const name of names) {
    const dir = directory(name)
    write(root, `${dir}/package.json`, {
      name, type: 'module', version: '1.2.3', icon: './icon.svg', dsh: { bundle: { patch: './cordis.patch.yml' } },
      exports: { '.': './must-not-run.js', './package.json': './package.json', './locale/*.json': './locale/*.json' },
    })
    write(root, `${dir}/must-not-run.js`, "throw new Error('metadata must not evaluate a provider')")
    write(root, `${dir}/icon.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    write(root, `${dir}/locale/en.json`, { meta: { title: 'Native agent', description: 'Delegate a task.' } })
    write(root, `${dir}/locale/zh.json`, { meta: { title: '原生智能体', description: '委派任务。' } })
    write(root, `${dir}/locale/ja.json`, { meta: { title: 'ネイティブエージェント', description: 'タスクを委派します。' } })
    for (const language of ['es', 'fr', 'de', 'ru', 'pt']) write(root, `${dir}/locale/${language}.json`, { meta: { title: 'Native agent', description: 'Delegate a task.' } })
  }
  write(root, output, '')
  return root
}

function updateManifest(root: string, name: string, changes: Record<string, unknown>): void {
  const path = `${directory(name)}/package.json`
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8')) as Record<string, unknown>
  write(root, path, { ...manifest, ...changes })
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('Official bundle catalog generation', () => {
  it('reads package resources without evaluating native provider entries or pinning a version', () => {
    const root = fixture()
    const entries = generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND)
    expect(entries.map(entry => entry.packageName)).toEqual(FIXTURE_ON_DEMAND)
    expect(entries[0]?.meta).toEqual({
      title: { en: 'Native agent', zh: '原生智能体', ja: 'ネイティブエージェント', ...Object.fromEntries(['es', 'fr', 'de', 'ru', 'pt'].map(id => [id, 'Native agent'])) },
      description: { en: 'Delegate a task.', zh: '委派任务。', ja: 'タスクを委派します。', ...Object.fromEntries(['es', 'fr', 'de', 'ru', 'pt'].map(id => [id, 'Delegate a task.'])) },
      icon: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}`,
    })
    expect(renderOfficialBundleCatalog(entries, generateOfficialBundleCatalog(root, FIXTURE_CONNECTORS))).not.toContain('1.2.3')
  })

  it('generates the connector catalog after the on-demand catalog, each in its own list order', () => {
    const root = fixture([...ON_DEMAND_BUNDLES, ...CONNECTOR_BUNDLES])
    syncOfficialBundleCatalog(root, false)
    const source = readFileSync(join(root, output), 'utf8')
    const [onDemand, connectors] = source.split('export const OFFICIAL_CONNECTOR_CATALOG')
    const names = (section = '') => [...section.matchAll(/packageName: '([^']+)'/g)].map(([, name]) => name)
    expect(names(onDemand)).toEqual(ON_DEMAND_BUNDLES)
    expect(names(connectors)).toEqual(CONNECTOR_BUNDLES)
  })

  it.each(['private', 'not-bundle', 'missing', 'duplicate'])('rejects %s catalog membership', (kind) => {
    const root = fixture()
    const name = FIXTURE_ON_DEMAND[0]
    if (kind === 'private') updateManifest(root, name, { private: true })
    if (kind === 'not-bundle') updateManifest(root, name, { dsh: {} })
    if (kind === 'missing') rmSync(join(root, directory(name)), { recursive: true })
    if (kind === 'duplicate') write(root, 'packages/subagent/duplicate/package.json', { name })
    expect(() => generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND)).toThrow(/public DSH bundle|duplicate workspace/)
  })

  it('embeds the package platform declaration and detects changes before providers are installed', () => {
    const root = fixture()
    const name = FIXTURE_ON_DEMAND[0]
    updateManifest(root, name, { dsh: { bundle: { patch: './cordis.patch.yml', platforms: ['darwin'] } } })
    expect(generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND)[0]?.platforms).toEqual(['darwin'])
    const rendered = renderOfficialBundleCatalog(generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND), [])
    expect(rendered).toContain("platforms: ['darwin']")
  })

  it.each([[], ['macos'], 'darwin'].map(platforms => ({ platforms })))('rejects invalid package platform metadata $platforms', ({ platforms }) => {
    const root = fixture()
    updateManifest(root, FIXTURE_ON_DEMAND[0], { dsh: { bundle: { patch: './cordis.patch.yml', platforms } } })
    expect(() => generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND)).toThrow('dsh.bundle.platforms')
  })

  it.each([false, true])('rejects an on-demand provider in the installed dependency closure (indirect=%s)', (indirect) => {
    const root = fixture()
    const name = FIXTURE_ON_DEMAND[0]
    write(root, 'apps/cli/package.json', { name: '@deepseek-ai/dsh', dependencies: { [indirect ? '@deepseek-ai/dsh-layer' : name]: '*' } })
    if (indirect) write(root, 'packages/bundle/layer/package.json', { name: '@deepseek-ai/dsh-layer', dependencies: { [name]: '*' } })
    expect(() => generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND)).toThrow('must not be installed by the DSH distribution')
  })

  it('requires distinct catalog admission and supports empty lists', () => {
    const root = fixture()
    expect(generateOfficialBundleCatalog(root, [])).toEqual([])
    expect(() => generateOfficialBundleCatalog(root, [FIXTURE_ON_DEMAND[0], FIXTURE_ON_DEMAND[0]])).toThrow('distinct package names')
  })

  it.each(['icon', ...SHIPPED_LOCALE_IDS])('rejects missing %s metadata', (resource) => {
    const root = fixture()
    const dir = directory(FIXTURE_ON_DEMAND[0])
    rmSync(join(root, dir, resource === 'icon' ? 'icon.svg' : `locale/${resource}.json`))
    expect(() => generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND)).toThrow()
  })

  it.each(SHIPPED_LOCALE_IDS)('requires explicit %s fields instead of metadata fallback text', (language) => {
    const root = fixture()
    write(root, `${directory(FIXTURE_ON_DEMAND[0])}/locale/${language}.json`, { meta: { description: 'Only a description.' } })
    expect(() => generateOfficialBundleCatalog(root, FIXTURE_ON_DEMAND)).toThrow(`explicit ${language} title and description`)
  })

  it('rejects stale output when the catalog content drifts', () => {
    const root = fixture([...ON_DEMAND_BUNDLES, ...CONNECTOR_BUNDLES])
    rmSync(join(root, output))
    syncOfficialBundleCatalog(root, false)
    expect(() => { syncOfficialBundleCatalog(root, true) }).not.toThrow()
    write(root, output, '// stale\n')
    expect(() => { syncOfficialBundleCatalog(root, true) }).toThrow('is stale')
    syncOfficialBundleCatalog(root, false)
    expect(() => { syncOfficialBundleCatalog(root, true) }).not.toThrow()
  })

  it('does not rewrite an already current catalog during explicit generation', () => {
    const root = fixture()
    syncOfficialBundleCatalog(root, false)
    const path = join(root, output)
    const timestamp = new Date('2000-01-01T00:00:00Z')
    utimesSync(path, timestamp, timestamp)
    const before = statSync(path).mtimeMs
    syncOfficialBundleCatalog(root, false)
    expect(statSync(path).mtimeMs).toBe(before)
    expect(() => { syncOfficialBundleCatalog(root, true) }).not.toThrow()
  })

  it('rejects a missing generated catalog without recreating it during freshness checking', () => {
    const root = fixture()
    rmSync(join(root, output))
    expect(() => { syncOfficialBundleCatalog(root, true) }).toThrow('is stale')
    expect(existsSync(join(root, output))).toBe(false)
  })
})
