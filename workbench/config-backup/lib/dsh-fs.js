import { lstat, readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  assertRealpathWithin,
  BUS_KEY,
  canonicalizeNearest,
  getDshHomeDir,
  hasNulByte,
  isWithinDir,
} from '../../_shared/dsh-fs.js'

export {
  assertRealpathWithin,
  BUS_KEY,
  canonicalizeNearest,
  getDshHomeDir,
  hasNulByte,
  isWithinDir,
}
export const MAX_DSH_FS_EXPORT_BYTES = 6 * 1024 * 1024

const BOARD_SCHEMA_FILES = new Set([
  'projects.yaml',
  'stages.yaml',
  'labels.yaml',
  'settings.yaml',
])

const PREFS_FILES = new Map([
  ['model-favorites.yaml', {
    id: 'prefs/model-favorites.yaml',
    prefix: 'prefs/model-favorites.yaml',
    mountIds: ['model-favorites', 'prefs-model-favorites', 'prefs/model-favorites'],
    plugin: 'dsh-model-favorites',
    entryId: 'model-favorites',
    domain: 'model_favorites',
    migratedDir: 'prefs',
    migratedTokens: ['model-favorites', 'model_favorites'],
  }],
  ['session-groups.yaml', {
    id: 'prefs/session-groups.yaml',
    prefix: 'prefs/session-groups.yaml',
    mountIds: ['session-groups', 'prefs-session-groups', 'prefs/session-groups'],
    plugin: 'dsh-session-groups',
    entryId: 'session-groups',
    domain: 'session_groups',
    migratedDir: 'prefs',
    migratedTokens: ['session-groups', 'session_groups'],
    defaultSelected: false,
  }],
  ['cheat-sheet.yaml', {
    id: 'prefs/cheat-sheet.yaml',
    prefix: 'prefs/cheat-sheet.yaml',
    mountIds: ['cheat-sheet', 'prefs-cheat-sheet', 'prefs/cheat-sheet'],
    plugin: 'dsh-cheat-sheet',
    entryId: 'cheat-sheet',
    domain: 'cheat_sheet',
    migratedDir: 'prefs',
    migratedTokens: ['cheat-sheet', 'cheat_sheet'],
  }],
])

export const DSH_FS_AREAS = [
  {
    id: 'board',
    prefix: 'board/',
    mountIds: ['board'],
    plugin: 'dsh-task-board',
    entryId: 'task-board',
    domain: 'task_board',
    migratedDir: 'board',
    migratedTokens: null,
  },
  {
    id: 'roles',
    prefix: 'roles/',
    mountIds: ['roles'],
    plugin: 'dsh-roles',
    entryId: 'roles',
    domain: 'roles',
    migratedDir: 'roles',
    migratedTokens: null,
  },
  {
    id: 'snippets',
    prefix: 'snippets/',
    mountIds: ['snippets'],
    plugin: 'dsh-prompt-shortcut',
    entryId: 'prompt-shortcut',
    domain: 'prompt_shortcut',
    migratedDir: 'snippets',
    migratedTokens: null,
  },
  {
    id: 'router',
    prefix: 'router/',
    mountIds: ['router', 'event-router'],
    plugin: 'dsh-event-router',
    entryId: 'event-router',
    domain: 'event_router',
    migratedDir: 'router',
    migratedTokens: null,
  },
  {
    id: 'paseo',
    prefix: 'paseo/',
    mountIds: ['paseo', 'paseo-hub'],
    plugin: 'dsh-paseo-hub',
    entryId: 'paseo-hub',
    domain: 'paseo_hub',
    migratedDir: 'paseo',
    migratedTokens: null,
  },
  ...PREFS_FILES.values(),
]

const AREA_BY_ID = new Map(DSH_FS_AREAS.map(area => [area.id, area]))
const AREA_BY_DOMAIN = new Map(DSH_FS_AREAS.map(area => [area.domain, area]))
const DYNAMIC_DSH_FS_AREAS = new Map()

const ROUTER_FILES = new Set(['rules.yaml', 'state.yaml'])
const SAFE_DYNAMIC_EXT_RE = /\.(?:ya?ml|md|json)$/i

export function registerDshFsArea(area) {
  if (!area || typeof area.id !== 'string' || !area.id || typeof area.prefix !== 'string' || !area.prefix) {
    return () => {}
  }
  const normalized = {
    id: area.id,
    prefix: area.prefix,
    mountIds: Array.isArray(area.mountIds) && area.mountIds.length > 0 ? [...area.mountIds] : [area.id],
    plugin: typeof area.plugin === 'string' && area.plugin ? area.plugin : `dsh-${area.id}`,
    entryId: typeof area.entryId === 'string' && area.entryId ? area.entryId : area.id,
    domain: typeof area.domain === 'string' ? area.domain : null,
    migratedDir: typeof area.migratedDir === 'string' ? area.migratedDir : area.id,
    migratedTokens: Array.isArray(area.migratedTokens) ? [...area.migratedTokens] : null,
    defaultSelected: area.defaultSelected !== false,
    ...(typeof area.match === 'function' ? { match: area.match } : {}),
    ...(typeof area.scan === 'function' ? { scan: area.scan } : {}),
  }
  DYNAMIC_DSH_FS_AREAS.set(normalized.id, normalized)
  return () => {
    if (DYNAMIC_DSH_FS_AREAS.get(normalized.id) === normalized) {
      DYNAMIC_DSH_FS_AREAS.delete(normalized.id)
    }
  }
}

export function listDshFsAreas() {
  const merged = new Map(DSH_FS_AREAS.map(area => [area.id, area]))
  for (const [id, area] of DYNAMIC_DSH_FS_AREAS) merged.set(id, area)
  return [...merged.values()]
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/
const MIGRATED_FILE_RE = /^\.migrated(?:[.-][^/]+)?\.json$/

const EXCLUDED_SEGMENTS = new Set([
  '_SCHEMA.md',
  '_created.jsonl',
  'assets.json',
  'annotations.jsonl',
  'decision.json',
  'revisions',
  'sessions',
  'action-displays',
  'receipts',
  'worker-notes',
])

export function resolveDshHome(ctx) {
  const configured = typeof ctx?.profileContext?.home === 'string' ? ctx.profileContext.home.trim() : ''
  return configured ? resolve(configured) : getDshHomeDir()
}

function isBannedSegment(segment) {
  if (!segment || segment === '.' || segment === '..' || segment.startsWith('.')) return true
  if (EXCLUDED_SEGMENTS.has(segment)) return true
  if (segment.includes('.tmp.')) return true
  if (segment.endsWith('.error.json') || segment.endsWith('.conflict.md')) return true
  if (!SAFE_SEGMENT_RE.test(segment)) return true
  return false
}

export function matchDshFsAllowlist(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0') || relPath.includes('\\')) return null
  if (relPath.startsWith('/') || relPath.endsWith('/')) return null
  const parts = relPath.split('/')
  if (parts.length < 2 || parts.length > 6) return null
  const [root, second, third, fourth, fifth, sixth] = parts
  for (let i = 0; i < parts.length; i += 1) {
    const segment = parts[i]
    // Allow legacy `.paseo` bundle directory specifically under `paseo/projects/<slug>/.paseo/<file>`
    if (root === 'paseo' && second === 'projects' && i === 3 && segment === '.paseo') continue
    if (isBannedSegment(segment)) return null
  }

  if (root === 'board') {
    const area = areaById('board')
    if (parts.length === 3 && second === 'schema' && BOARD_SCHEMA_FILES.has(third)) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 0 }
    }
    if (parts.length === 3 && second === 'tasks') {
      if (third.startsWith('new-')) return null
      if (third.endsWith('.md') && third.length > 3) {
        return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
      }
      if (third.endsWith('.notes.jsonl') && third.length > 12) {
        return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
      }
    }
    if (parts.length === 3 && second === 'routines') {
      if (third.startsWith('new-')) return null
      if (third.endsWith('.md') && third.length > 3) {
        return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
      }
    }
    if (second === 'chief-of-staff') {
      if (parts.length === 3 && third === 'desks.yaml') {
        return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 0 }
      }
      if (parts.length === 5 && third === 'desks' && fourth && SAFE_DYNAMIC_EXT_RE.test(fifth)) {
        return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
      }
      if (parts.length === 6 && third === 'desks' && fourth && fifth === 'wiki' && sixth && sixth.endsWith('.md')) {
        return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
      }
    }
    return null
  }

  if (root === 'roles') {
    const area = areaById('roles')
    if (parts.length === 2 && second === '_order.yaml') {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 0 }
    }
    if (parts.length === 3 && third === 'ROLE.md') {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
    }
    if (parts.length === 5 && third === 'skills' && fifth === 'SKILL.md' && fourth) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
    }
    return null
  }

  if (root === 'snippets') {
    const area = areaById('snippets')
    if (parts.length === 2 && second === '_meta.yaml') {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 0 }
    }
    if (parts.length === 2 && second.endsWith('.md') && second.length > 3) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
    }
    return null
  }

  if (root === 'router') {
    const area = areaById('router')
    if (parts.length === 2 && ROUTER_FILES.has(second)) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: second === 'rules.yaml' ? 0 : 1 }
    }
    return null
  }

  if (root === 'paseo') {
    const area = areaById('paseo')
    if (parts.length === 3 && second === 'triggers' && (third.endsWith('.yaml') || third.endsWith('.yml')) && third.length > 5) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 0 }
    }
    if (parts.length === 5 && second === 'projects' && third && fourth === '.paseo' && fifth && SAFE_DYNAMIC_EXT_RE.test(fifth)) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
    }
    return null
  }

  if (root === 'prefs' && parts.length === 2) {
    const area = PREFS_FILES.get(second)
    if (area) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 0 }
    }
  }

  for (const area of DYNAMIC_DSH_FS_AREAS.values()) {
    if (!relPath.startsWith(area.prefix)) continue
    if (typeof area.match === 'function') {
      const custom = area.match(relPath, parts)
      if (custom) {
        return {
          relPath,
          area: area.id,
          plugin: area.plugin,
          domain: area.domain,
          priority: Number.isInteger(custom.priority) ? custom.priority : 1,
        }
      }
      continue
    }
    const leaf = parts.at(-1)
    if (leaf && SAFE_DYNAMIC_EXT_RE.test(leaf)) {
      return { relPath, area: area.id, plugin: area.plugin, domain: area.domain, priority: 1 }
    }
  }

  return null
}

export function areaForDomain(domainName) {
  for (const area of DYNAMIC_DSH_FS_AREAS.values()) {
    if (area.domain === domainName) return area
  }
  return AREA_BY_DOMAIN.get(domainName) ?? null
}

export function areaById(id) {
  return DYNAMIC_DSH_FS_AREAS.get(id) ?? AREA_BY_ID.get(id) ?? null
}

async function readDirEntries(dirPath) {
  try {
    return await readdir(dirPath, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return []
    throw error
  }
}

async function isRegularSafeFile(fsRoot, fullPath) {
  try {
    const info = await lstat(fullPath)
    if (info.isSymbolicLink() || !info.isFile()) return null
    const canonical = await assertRealpathWithin(fsRoot, fullPath)
    return { canonical, size: info.size }
  } catch {
    return null
  }
}

async function isSafeDirectory(fsRoot, fullPath) {
  try {
    const info = await lstat(fullPath)
    if (info.isSymbolicLink() || !info.isDirectory()) return false
    await assertRealpathWithin(fsRoot, fullPath)
    return true
  } catch {
    return false
  }
}

export async function detectInstalledDshFsPlugins(ctx, dshHome, openDomains) {
  const installed = new Set()
  const fsRoot = join(dshHome, 'fs')

  const areas = listDshFsAreas()
  const matchMount = mount => {
    if (!mount || typeof mount !== 'object') return
    for (const area of areas) {
      if (mount.plugin === area.plugin || (typeof mount.id === 'string' && area.mountIds.includes(mount.id))) {
        installed.add(area.plugin)
      }
    }
  }

  try {
    const raw = await readFile(join(dshHome, 'ro', 'mounts.json'), 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed?.mounts)) {
      for (const mount of parsed.mounts) matchMount(mount)
    }
  } catch {}

  const bus = globalThis[BUS_KEY]
  if (bus && typeof bus.listMounts === 'function') {
    try {
      const canonicalFsRoot = await canonicalizeNearest(fsRoot)
      const mounts = bus.listMounts()
      if (Array.isArray(mounts)) {
        for (const mount of mounts) {
          if (typeof mount?.root !== 'string') continue
          const canonicalMountRoot = await canonicalizeNearest(mount.root)
          if (isWithinDir(canonicalFsRoot, canonicalMountRoot)) {
            matchMount(mount)
          }
        }
      }
    } catch {}
  }

  if (openDomains && typeof openDomains.has === 'function') {
    for (const area of areas) {
      if (area.domain && openDomains.has(area.domain)) installed.add(area.plugin)
    }
  } else {
    const storageDomain = ctx?.get?.('storageDomain')
    if (storageDomain && typeof storageDomain.get === 'function') {
      for (const area of areas) {
        if (area.domain && storageDomain.get(area.domain)) installed.add(area.plugin)
      }
    }
  }

  const checkEntry = entry => {
    const opts = entry?.options
    if (!opts || opts.disabled === true) return
    for (const area of areas) {
      if (opts.name === area.plugin || opts.id === area.entryId || opts.id === area.plugin) {
        installed.add(area.plugin)
      }
    }
  }

  const configEditor = ctx?.configEditor
  if (configEditor && typeof configEditor.entries === 'function') {
    for (const entry of configEditor.entries()) checkEntry(entry)
  }
  if (configEditor && typeof configEditor.configuration === 'function') {
    for (const row of configEditor.configuration()) checkEntry(row?.entry)
  }

  return installed
}

export async function detectMigratedAreas(dshHome) {
  const fsRoot = join(dshHome, 'fs')
  const migrated = new Set()
  const dirCache = new Map()

  const getEntries = async subDir => {
    if (dirCache.has(subDir)) return dirCache.get(subDir)
    const dirPath = join(fsRoot, subDir)
    const entries = await isSafeDirectory(fsRoot, dirPath) ? await readDirEntries(dirPath) : []
    const files = entries
      .filter(entry => entry.isFile() && MIGRATED_FILE_RE.test(entry.name))
      .map(entry => entry.name)
    dirCache.set(subDir, files)
    return files
  }

  for (const area of listDshFsAreas()) {
    const markerFiles = await getEntries(area.migratedDir)
    if (markerFiles.length === 0) continue
    if (!area.migratedTokens) {
      migrated.add(area.id)
      continue
    }
    let matched = false
    for (const name of markerFiles) {
      const lower = name.toLowerCase()
      if (area.migratedTokens.some(token => lower.includes(token))) {
        matched = true
        break
      }
      if (name === '.migrated.json') {
        try {
          const markerPath = await assertRealpathWithin(fsRoot, join(fsRoot, area.migratedDir, name))
          const parsed = JSON.parse(await readFile(markerPath, 'utf8'))
          if (
            parsed?.sourceDomain === area.domain
            || parsed?.plugin === area.plugin
            || (Array.isArray(parsed?.domains) && parsed.domains.includes(area.domain))
          ) {
            matched = true
            break
          }
          if (
            parsed && typeof parsed === 'object'
            && !parsed.sourceDomain && !parsed.plugin && !Array.isArray(parsed.domains)
          ) {
            const prefTarget = await isRegularSafeFile(fsRoot, join(fsRoot, ...area.prefix.split('/')))
            if (prefTarget) {
              matched = true
              break
            }
          }
        } catch {}
      }
    }
    if (matched) migrated.add(area.id)
  }

  return migrated
}

export async function scanAllowlistedDshFs(dshHome, installedPlugins) {
  const fsRoot = join(dshHome, 'fs')
  if (!(await isSafeDirectory(fsRoot, fsRoot))) return []

  const candidates = []
  const addCandidate = async relPath => {
    const spec = matchDshFsAllowlist(relPath)
    if (!spec) return
    if (installedPlugins && !installedPlugins.has(spec.plugin)) return
    const fullPath = join(fsRoot, ...relPath.split('/'))
    const fileInfo = await isRegularSafeFile(fsRoot, fullPath)
    if (!fileInfo) return
    candidates.push({
      ...spec,
      fullPath: fileInfo.canonical,
      size: fileInfo.size,
    })
  }

  if (!installedPlugins || installedPlugins.has('dsh-task-board')) {
    const boardSchemaDir = join(fsRoot, 'board', 'schema')
    if (await isSafeDirectory(fsRoot, boardSchemaDir)) {
      for (const fileName of BOARD_SCHEMA_FILES) {
        await addCandidate(`board/schema/${fileName}`)
      }
    }
    const boardTasksDir = join(fsRoot, 'board', 'tasks')
    if (await isSafeDirectory(fsRoot, boardTasksDir)) {
      for (const entry of await readDirEntries(boardTasksDir)) {
        if (!entry.isFile()) continue
        await addCandidate(`board/tasks/${entry.name}`)
      }
    }
    const boardRoutinesDir = join(fsRoot, 'board', 'routines')
    if (await isSafeDirectory(fsRoot, boardRoutinesDir)) {
      for (const entry of await readDirEntries(boardRoutinesDir)) {
        if (!entry.isFile()) continue
        await addCandidate(`board/routines/${entry.name}`)
      }
    }
    const cosRootDir = join(fsRoot, 'board', 'chief-of-staff')
    if (await isSafeDirectory(fsRoot, cosRootDir)) {
      await addCandidate('board/chief-of-staff/desks.yaml')
      const desksDir = join(cosRootDir, 'desks')
      if (await isSafeDirectory(fsRoot, desksDir)) {
        for (const deskEntry of await readDirEntries(desksDir)) {
          if (!deskEntry.isDirectory() || isBannedSegment(deskEntry.name)) continue
          const deskDir = join(desksDir, deskEntry.name)
          if (!(await isSafeDirectory(fsRoot, deskDir))) continue
          for (const item of await readDirEntries(deskDir)) {
            if (item.isFile()) {
              await addCandidate(`board/chief-of-staff/desks/${deskEntry.name}/${item.name}`)
            } else if (item.isDirectory() && item.name === 'wiki') {
              const wikiDir = join(deskDir, 'wiki')
              if (await isSafeDirectory(fsRoot, wikiDir)) {
                for (const wikiFile of await readDirEntries(wikiDir)) {
                  if (!wikiFile.isFile()) continue
                  await addCandidate(`board/chief-of-staff/desks/${deskEntry.name}/wiki/${wikiFile.name}`)
                }
              }
            }
          }
        }
      }
    }
  }

  if (!installedPlugins || installedPlugins.has('dsh-roles')) {
    const rolesDir = join(fsRoot, 'roles')
    if (await isSafeDirectory(fsRoot, rolesDir)) {
      await addCandidate('roles/_order.yaml')
      for (const entry of await readDirEntries(rolesDir)) {
        if (!entry.isDirectory() || isBannedSegment(entry.name)) continue
        const roleDir = join(rolesDir, entry.name)
        if (!(await isSafeDirectory(fsRoot, roleDir))) continue
        await addCandidate(`roles/${entry.name}/ROLE.md`)
        const skillsDir = join(roleDir, 'skills')
        if (await isSafeDirectory(fsRoot, skillsDir)) {
          for (const skillEntry of await readDirEntries(skillsDir)) {
            if (!skillEntry.isDirectory() || isBannedSegment(skillEntry.name)) continue
            const skillDir = join(skillsDir, skillEntry.name)
            if (!(await isSafeDirectory(fsRoot, skillDir))) continue
            await addCandidate(`roles/${entry.name}/skills/${skillEntry.name}/SKILL.md`)
          }
        }
      }
    }
  }

  if (!installedPlugins || installedPlugins.has('dsh-prompt-shortcut')) {
    const snippetsDir = join(fsRoot, 'snippets')
    if (await isSafeDirectory(fsRoot, snippetsDir)) {
      for (const entry of await readDirEntries(snippetsDir)) {
        if (!entry.isFile()) continue
        await addCandidate(`snippets/${entry.name}`)
      }
    }
  }

  const prefsDir = join(fsRoot, 'prefs')
  if (await isSafeDirectory(fsRoot, prefsDir)) {
    for (const [fileName, area] of PREFS_FILES) {
      if (installedPlugins && !installedPlugins.has(area.plugin)) continue
      await addCandidate(`prefs/${fileName}`)
    }
  }

  if (!installedPlugins || installedPlugins.has('dsh-event-router')) {
    const routerDir = join(fsRoot, 'router')
    if (await isSafeDirectory(fsRoot, routerDir)) {
      for (const fileName of ROUTER_FILES) {
        await addCandidate(`router/${fileName}`)
      }
    }
  }

  if (!installedPlugins || installedPlugins.has('dsh-paseo-hub')) {
    const paseoDir = join(fsRoot, 'paseo')
    if (await isSafeDirectory(fsRoot, paseoDir)) {
      const triggersDir = join(paseoDir, 'triggers')
      if (await isSafeDirectory(fsRoot, triggersDir)) {
        for (const entry of await readDirEntries(triggersDir)) {
          if (!entry.isFile()) continue
          await addCandidate(`paseo/triggers/${entry.name}`)
        }
      }
      const projectsDir = join(paseoDir, 'projects')
      if (await isSafeDirectory(fsRoot, projectsDir)) {
        for (const projEntry of await readDirEntries(projectsDir)) {
          if (!projEntry.isDirectory() || isBannedSegment(projEntry.name)) continue
          const bundleDir = join(projectsDir, projEntry.name, '.paseo')
          if (!(await isSafeDirectory(fsRoot, bundleDir))) continue
          for (const fileEntry of await readDirEntries(bundleDir)) {
            if (!fileEntry.isFile()) continue
            await addCandidate(`paseo/projects/${projEntry.name}/.paseo/${fileEntry.name}`)
          }
        }
      }
    }
  }

  for (const area of DYNAMIC_DSH_FS_AREAS.values()) {
    if (installedPlugins && !installedPlugins.has(area.plugin)) continue
    if (typeof area.scan === 'function') {
      await area.scan(fsRoot, addCandidate)
      continue
    }
    const baseDirRel = area.prefix.replace(/\/+$/, '')
    const baseDir = join(fsRoot, ...baseDirRel.split('/'))
    if (!(await isSafeDirectory(fsRoot, baseDir))) continue
    for (const entry of await readDirEntries(baseDir)) {
      if (!entry.isFile()) continue
      await addCandidate(`${baseDirRel}/${entry.name}`)
    }
  }

  candidates.sort((a, b) => a.priority - b.priority || a.relPath.localeCompare(b.relPath))
  return candidates
}
