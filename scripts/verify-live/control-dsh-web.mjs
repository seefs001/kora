#!/usr/bin/env node
/**
 * Isolated live verification harness for self-maintained `deepseek-harness` (`dsh web`).
 *
 * Boots a disposable `dsh web` server directly from this checkout's `apps/cli/lib/bin.js`
 * with an isolated `DSH_HOME`, binds `127.0.0.1:0`, authenticates via session auth, mounts
 * an isolated read-only runtime probe overlay (`GET /__verify/runtime`), verifies live
 * `__DSH_BOOT__.entries` + `/plugins/*` script fetchability, HTTP probes, DSH-FS mounts,
 * and cleans up only its own process group while keeping `$PROOF_DIR` intact.
 */

import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DEFAULT_DSH_BIN = join(REPO_ROOT, 'apps/cli/lib/bin.js')
const FATAL_LOG_PATTERNS = [
  /Uncaught Error/i,
  /UnhandledPromiseRejection/i,
  /ClientPackageCompositionError/,
  /ERR_MODULE_NOT_FOUND/,
  /SyntaxError:/,
]

/**
 * Declarative capability probes covering all 3 migration forms:
 * - `plugin`: built-in Cordis plugin with optional `dsh.client`
 * - `core-merged`: capability merged into an existing host/client package
 * - `module`: internal library or host-only capability without standalone `dsh.client`
 *
 * Each wave appends its migrated capabilities here so `doctor --wave <N|all>` verifies 100% live.
 */
const CAPABILITY_PROBES = [
  {
    id: 'host-dsh-fs',
    wave: 0,
    form: 'core-merged',
    service: 'dshFs',
    ssePath: '/dsh-fs/events',
  },
  {
    id: 'host-session-lifecycle',
    wave: 0,
    form: 'core-merged',
    service: 'sessionLifecycle',
  },
  {
    id: 'host-daemon-registry',
    wave: 0,
    form: 'core-merged',
    service: 'daemonRegistry',
  },
  {
    id: 'host-client-preferences',
    wave: 0,
    form: 'core-merged',
    http: { method: 'GET', path: '/api/client-prefs', expectStatus: 200 },
  },
  {
    id: 'client-ui-layout',
    wave: 0,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-client-ui-layout',
    bundleContains: 'navigatePanel',
  },
  {
    id: 'client-ui-machines',
    wave: 0,
    form: 'plugin',
    bootEntryId: '@deepseek-ai/dsh-client-ui-machines',
  },
  {
    id: 'core-keep-awake',
    wave: 1,
    form: 'core-merged',
    runtimeCheck: rt => (rt?.platform === 'darwin' ? rt?.keepAwakeActive === true : true),
  },
  {
    id: 'core-recent-sessions',
    wave: 1,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-client-ui-reference',
    bundleContains: 'Date.parse',
  },
  {
    id: 'core-subagent-model',
    wave: 1,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-client-ui-model-selection',
    bundleContains: 'subagent-model',
  },
  {
    id: 'core-quote-jump',
    wave: 1,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-message-quotes',
    bundleContains: 'dsh-quote-jump',
  },
  {
    id: 'core-open-in-default',
    wave: 1,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-client-ui-open-in-app',
    bundleContains: 'SessionHeaderOpenInApp',
  },
  {
    id: 'core-session-jump',
    wave: 1,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-client-ui-reference',
    bundleContains: 'session-jump-overlay',
  },
  {
    id: 'core-subagent-peek',
    wave: 1,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-client-ui-subagent',
    bundleContains: 'subagent-peek',
  },
  {
    id: 'core-tool-lens',
    wave: 1,
    form: 'core-merged',
    bootEntryId: '@deepseek-ai/dsh-client-ui-tool',
    bundleContains: 'tool-lens',
  },
  {
    id: 'core-service-tier',
    wave: 2,
    form: 'core-merged',
    http: { method: 'GET', path: '/service-tier/state', expectStatus: 200 },
    bootEntryId: '@deepseek-ai/dsh-client-ui-model-selection',
    bundleContains: 'service-tier',
  },
  // --- All 33 built-in workbench/* plugins (mounted via @deepseek-ai/dsh-workbench) ---
  { id: 'wb-acp-workbench', wave: 4, form: 'plugin', bootEntryId: 'dsh-acp-workbench', http: { method: 'GET', path: '/acp-workbench/state', expectStatus: 200 }, dshFsPath: 'ro/acp/templates.json' },
  { id: 'wb-annotations', wave: 3, form: 'plugin', bootEntryId: 'dsh-annotations', http: { method: 'GET', path: '/annotations/state?sessionId=verify-probe', expectStatus: 200 } },
  { id: 'wb-artifacts', wave: 4, form: 'plugin', bootEntryId: 'dsh-artifacts', http: { method: 'POST', path: '/artifacts/op', body: { action: 'info' }, expectStatus: 200 } },
  { id: 'wb-auto-review-model', wave: 2, form: 'plugin', bootEntryId: 'dsh-auto-review-model', http: { method: 'GET', path: '/auto-review-model/state', expectStatus: 200 } },
  { id: 'wb-bark-notify', wave: 3, form: 'plugin', bootEntryId: 'dsh-bark-notify', http: { method: 'GET', path: '/bark-notify/state', expectStatus: 200 } },
  { id: 'wb-branch-switcher', wave: 2, form: 'plugin', bootEntryId: 'dsh-branch-switcher' },
  { id: 'wb-cheat-sheet', wave: 3, form: 'plugin', bootEntryId: 'dsh-cheat-sheet', http: { method: 'GET', path: '/cheat-sheet/state', expectStatus: 200 }, dshFsPath: 'fs/prefs/cheat-sheet.yaml' },
  { id: 'wb-chief-of-staff', wave: 5, form: 'plugin', bootEntryId: 'dsh-chief-of-staff', http: { method: 'GET', path: '/chief-of-staff/state', expectStatus: 200 }, service: 'chiefOfStaff' },
  { id: 'wb-compute', wave: 4, form: 'plugin', bootEntryId: 'dsh-compute' },
  { id: 'wb-config-backup', wave: 2, form: 'plugin', bootEntryId: 'dsh-config-backup', http: { method: 'GET', path: '/config-backup/inventory', expectStatus: 200 } },
  { id: 'wb-diagram-preview', wave: 2, form: 'plugin', bootEntryId: 'dsh-diagram-preview' },
  { id: 'wb-event-router', wave: 5, form: 'plugin', bootEntryId: 'dsh-event-router', http: { method: 'GET', path: '/event-router/state', expectStatus: 200 }, dshFsPath: 'fs/router/_SCHEMA.md', service: 'eventRouter' },
  { id: 'wb-git-changes', wave: 2, form: 'plugin', bootEntryId: 'dsh-git-changes', http: { method: 'GET', path: '/git-changes/status', expectStatus: 400, bodyContains: 'sessionId' } },
  { id: 'wb-github-panel', wave: 4, form: 'plugin', bootEntryId: 'dsh-github-panel', http: { method: 'GET', path: '/github-panel/config', expectStatus: 200 }, dshFsPath: 'ro/github/_SCHEMA.md' },
  { id: 'wb-herdr', wave: 4, form: 'plugin', bootEntryId: 'dsh-herdr', http: { method: 'GET', path: '/api/herdr/status', expectStatus: 200 }, dshFsPath: 'ro/herdr/_SCHEMA.md' },
  { id: 'wb-image-gen', wave: 3, form: 'plugin', bootEntryId: 'dsh-image-gen', http: { method: 'GET', path: '/image-gen/state', expectStatus: 200 } },
  { id: 'wb-live-ui', wave: 4, form: 'plugin', bootEntryId: 'dsh-live-ui', http: { method: 'GET', path: '/live-ui/state', expectStatus: 200 } },
  { id: 'wb-message-actions', wave: 2, form: 'plugin', bootEntryId: 'dsh-message-actions' },
  { id: 'wb-message-edit', wave: 2, form: 'plugin', bootEntryId: 'dsh-message-edit' },
  { id: 'wb-model-favorites', wave: 2, form: 'plugin', bootEntryId: 'dsh-model-favorites', http: { method: 'GET', path: '/model-favorites/state', expectStatus: 200 }, dshFsPath: 'fs/prefs/model-favorites.yaml' },
  { id: 'wb-model-reference', wave: 2, form: 'plugin', bootEntryId: 'dsh-model-reference', http: { method: 'GET', path: '/model-reference/state', expectStatus: 200 } },
  { id: 'wb-paseo-hub', wave: 4, form: 'plugin', bootEntryId: 'dsh-paseo-hub', http: { method: 'GET', path: '/paseo-hub/state', expectStatus: 200 }, dshFsPath: 'fs/paseo/_SCHEMA.md' },
  { id: 'wb-patch-preview', wave: 2, form: 'plugin', bootEntryId: 'dsh-patch-preview' },
  { id: 'wb-pi-mcp', wave: 2, form: 'plugin', bootEntryId: 'dsh-pi-mcp', http: { method: 'GET', path: '/pi-mcp/state', expectStatus: 200 } },
  { id: 'wb-pi-tools', wave: 4, form: 'plugin', bootEntryId: 'dsh-pi-tools', http: { method: 'GET', path: '/pi-tools/codemode-models', expectStatus: 200 } },
  { id: 'wb-prompt-optimizer', wave: 3, form: 'plugin', bootEntryId: 'dsh-prompt-optimizer' },
  { id: 'wb-prompt-shortcut', wave: 3, form: 'plugin', bootEntryId: 'dsh-prompt-shortcut', http: { method: 'GET', path: '/prompt-shortcut/state', expectStatus: 200 }, dshFsPath: 'fs/snippets/_SCHEMA.md' },
  { id: 'wb-roles', wave: 3, form: 'plugin', bootEntryId: 'dsh-roles', http: { method: 'GET', path: '/roles/state', expectStatus: 200 }, dshFsPath: 'fs/roles/_SCHEMA.md' },
  { id: 'wb-session-groups', wave: 3, form: 'plugin', bootEntryId: 'dsh-session-groups', http: { method: 'GET', path: '/session-groups/state', expectStatus: 200 }, dshFsPath: 'fs/prefs/session-groups.yaml' },
  { id: 'wb-side-chat', wave: 2, form: 'plugin', bootEntryId: 'dsh-side-chat', http: { method: 'GET', path: '/side-chat/btw?sessionId=verify-probe', expectStatus: 200 } },
  { id: 'wb-task-board', wave: 4, form: 'plugin', bootEntryId: 'dsh-task-board', http: { method: 'GET', path: '/task-board/state', expectStatus: 200 }, dshFsPath: 'fs/board/_SCHEMA.md', service: 'taskBoard' },
  { id: 'wb-web-access', wave: 3, form: 'plugin', bootEntryId: 'dsh-web-access', http: { method: 'GET', path: '/web-access/state', expectStatus: 200 } },
  { id: 'wb-workspace-manager', wave: 2, form: 'plugin', bootEntryId: 'dsh-workspace-manager', http: { method: 'GET', path: '/workspace-manager/check', expectStatus: 200 } },
  // --- Retired negative check ---
  { id: 'retired-ai-mascot', wave: 1, form: 'retired', absentBootEntryId: 'dsh-ai-mascot' },
]

function parseArgs(argv) {
  const cmd = argv[2]
  const flags = {}
  for (let i = 3; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true
    } else {
      flags[key] = next
      i += 1
    }
  }
  return { cmd, flags }
}

function die(message, extra) {
  const payload = extra ? { ok: false, error: message, ...extra } : { ok: false, error: message }
  console.error(JSON.stringify(payload, null, 2))
  process.exit(1)
}

function isolatedEnv(dshHome) {
  const env = { ...process.env }
  env.DSH_HOME = dshHome
  env.DSH_AUTH_DIR = join(dshHome, 'auth')
  env.NO_COLOR = '1'
  return env
}

function runDshSync(dshBin, args, env, input) {
  const res = spawnSync(process.execPath, [dshBin, ...args], {
    cwd: REPO_ROOT,
    env,
    input,
    encoding: 'utf8',
    timeout: 60_000,
  })
  return res
}

function createRuntimeProbeOverlay(runDir) {
  const overlayDir = join(runDir, 'verify-probe-overlay')
  mkdirSync(overlayDir, { recursive: true })
  const pkgJson = {
    name: 'dsh-verify-runtime-probe',
    version: '0.0.1',
    type: 'module',
    main: './index.js',
    exports: { '.': './index.js', './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }
  writeFileSync(join(overlayDir, 'package.json'), JSON.stringify(pkgJson, null, 2) + '\n')
  writeFileSync(
    join(overlayDir, 'cordis.patch.yml'),
    '- insert:\n    - id: verify-runtime-probe\n      name: dsh-verify-runtime-probe\n',
  )
  const indexSource = `
export const name = 'verify-runtime-probe'
export const inject = ['webServer']

const SERVICE_KEYS = [
  'dshFs', 'sessionLifecycle', 'daemonRegistry', 'clientPreferences',
  'sandboxProvider', 'mcpManager', 'tools', 'workspaceRegistry',
  'taskBoard', 'chiefOfStaff', 'eventRouter', 'roles', 'acpWorkbench',
  'piCodemode', 'githubPanel', 'artifacts', 'webApp',
]

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/__verify/runtime',
    auth: 'required',
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false }))
        return
      }
      const services = {}
      for (const key of SERVICE_KEYS) {
        try {
          services[key] = ctx.get(key) !== undefined
        } catch {
          services[key] = false
        }
      }
      let mounts = []
      try {
        const dshFs = ctx.get('dshFs')
        if (dshFs && typeof dshFs.listMounts === 'function') {
          mounts = dshFs.listMounts()
        }
      } catch {}
      let toolNames = []
      try {
        const tools = ctx.get('tools')
        if (tools && typeof tools.list === 'function') {
          toolNames = tools.list().map(t => t?.name).filter(Boolean).sort()
        }
      } catch {}
      let keepAwakeActive = false
      try {
        const webApp = ctx.get('webApp')
        if (webApp && typeof webApp.isKeepAwakeActive === 'function') {
          keepAwakeActive = webApp.isKeepAwakeActive()
        }
      } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        ok: true,
        platform: process.platform,
        pid: process.pid,
        keepAwakeActive,
        services,
        mounts,
        toolNames,
      }))
    },
  }), 'verify-runtime-probe: /__verify/runtime')
}
`
  writeFileSync(join(overlayDir, 'index.js'), indexSource.trimStart())
  return overlayDir
}

function resolveProbesForWave(waveFlag) {
  if (waveFlag === undefined || waveFlag === 'all') return CAPABILITY_PROBES
  const maxWave = Number(waveFlag)
  if (!Number.isFinite(maxWave)) die(`Invalid --wave value: ${String(waveFlag)}`)
  return CAPABILITY_PROBES.filter(p => p.wave <= maxWave)
}

async function fetchWithCookie(url, { method = 'GET', cookie, origin, body, headers = {}, timeoutMs = 15_000 } = {}) {
  const reqHeaders = { ...headers }
  if (cookie) reqHeaders.Cookie = cookie
  if (method !== 'GET' && origin) reqHeaders.Origin = origin
  let payload
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json'
    payload = typeof body === 'string' ? body : JSON.stringify(body)
  }
  const resp = await fetch(url, {
    method,
    headers: reqHeaders,
    body: payload,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await resp.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: resp.status, headers: resp.headers, text, json }
}

function extractSetCookie(headers) {
  const getSetCookie = headers.getSetCookie?.()
  const list = Array.isArray(getSetCookie) && getSetCookie.length > 0
    ? getSetCookie
    : (headers.get('set-cookie') ? [headers.get('set-cookie')] : [])
  return list.map(c => c.split(';')[0]).filter(Boolean).join('; ')
}

function parseBootGraph(html) {
  const marker = 'globalThis["__DSH_BOOT__"]'
  const idx = html.indexOf(marker)
  if (idx === -1) return null
  const eq = html.indexOf('=', idx)
  const start = html.indexOf('{', eq)
  if (start === -1) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

async function sleep(ms) {
  await new Promise(r => setTimeout(r, ms))
}

async function cmdStart(flags) {
  const runDir = resolve(flags.run || `/tmp/dsh-web-verify-${Date.now()}`)
  const proofDir = resolve(flags.proof || `/tmp/dsh-web-proof-${Date.now()}`)
  const dshBin = resolve(flags.bin || DEFAULT_DSH_BIN)
  const timeoutMs = Number(flags.timeout || 30_000)
  const wave = flags.wave ?? '0'

  if (!existsSync(dshBin)) {
    die(`Built CLI binary missing at ${dshBin}. Run "pnpm run build:artifacts" first.`)
  }
  if (proofDir === runDir || proofDir.startsWith(runDir + '/')) {
    die('--proof directory must live outside --run so stop cleanup preserves artifacts.')
  }

  const dshHome = join(runDir, 'dsh-home')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(proofDir, { recursive: true })
  const env = isolatedEnv(dshHome)

  // 1. Seed verify profile from shipped web template
  const dumpRes = runDshSync(dshBin, ['--profile', 'verify', '--from-default-profile', 'web', '--dump-config'], env)
  if (dumpRes.status !== 0) {
    die('Failed to seed verify profile', { stderr: dumpRes.stderr, stdout: dumpRes.stdout })
  }
  const dumpedConfig = dumpRes.stdout
  writeFileSync(join(runDir, 'dumped-config.yml'), dumpedConfig)

  // 2. Provision disposable session-auth user if session auth is active
  const usesSessionAuth = /authentication-session/.test(dumpedConfig)
  const password = randomBytes(18).toString('base64url')
  if (usesSessionAuth) {
    const authRes = runDshSync(
      dshBin,
      ['auth', 'set-user', 'verify', '--password-stdin', '--data-dir', join(dshHome, 'auth')],
      env,
      password + '\n',
    )
    if (authRes.status !== 0) {
      die('Failed to provision verify user', { stderr: authRes.stderr, stdout: authRes.stdout })
    }
  }

  // 3. Link disposable runtime probe overlay
  const overlayDir = createRuntimeProbeOverlay(runDir)
  const addRes = runDshSync(dshBin, ['plugin', '--profile', 'verify', 'add', `link:${overlayDir}`], env)
  if (addRes.status !== 0) {
    die('Failed to attach verify-runtime-probe overlay', { stderr: addRes.stderr, stdout: addRes.stdout })
  }

  // 4. Spawn isolated dsh web server in its own process group
  const logPath = join(runDir, 'server.log')
  const logFd = openSync(logPath, 'w')
  const childArgs = [dshBin, '--profile', 'verify', '--host', '127.0.0.1', '--port', '0', '--no-open']
  if (typeof flags.patch === 'string') childArgs.push('--patch', resolve(flags.patch))

  const child = spawn(process.execPath, childArgs, {
    cwd: REPO_ROOT,
    env,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  })
  child.unref()

  const deadline = Date.now() + timeoutMs
  let baseUrl = null
  let legacyTokenUrl = null
  while (Date.now() < deadline) {
    if (existsSync(logPath)) {
      const log = readFileSync(logPath, 'utf8')
      const m = log.match(/dsh web:\s+(https?:\/\/127\.0\.0\.1:\d+(?:\/\?token=[^\s]+)?)/i)
      if (m) {
        const rawUrl = m[1]
        const u = new URL(rawUrl)
        baseUrl = u.origin
        if (u.searchParams.has('token')) legacyTokenUrl = rawUrl
        break
      }
    }
    try {
      process.kill(child.pid, 0)
    } catch {
      die('dsh web exited prematurely', { log: existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-2000) : '' })
    }
    await sleep(200)
  }
  if (!baseUrl) {
    try { process.kill(-child.pid, 'SIGTERM') } catch {}
    die('Timed out waiting for dsh web ready line', { log: existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-2000) : '' })
  }

  // 5. Authenticate owner session cookie
  const verifyUser = 'verify'
  let cookie = ''
  if (usesSessionAuth) {
    const login = await fetchWithCookie(`${baseUrl}/auth/login`, {
      method: 'POST',
      origin: baseUrl,
      body: { username: verifyUser, password },
    })
    cookie = extractSetCookie(login.headers)
    if (login.status >= 400 || !cookie) {
      try { process.kill(-child.pid, 'SIGTERM') } catch {}
      die('Owner login failed', { status: login.status, body: login.text.slice(0, 500) })
    }
  } else if (legacyTokenUrl) {
    const login = await fetchWithCookie(legacyTokenUrl)
    cookie = extractSetCookie(login.headers)
  }

  const gitHead = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
  // Persist temporary credentials ONLY inside 0600 disposable runDir so authorized ego-browser verification can log in
  const instance = {
    pid: child.pid,
    baseUrl,
    cookie,
    verifyUsername: verifyUser,
    verifyPassword: usesSessionAuth ? password : null,
    authMode: usesSessionAuth ? 'session' : 'token',
    runDir,
    dshHome,
    proofDir,
    logPath,
    dshBin,
    wave,
    gitHead,
    startedAt: new Date().toISOString(),
  }
  writeFileSync(join(runDir, 'instance.json'), JSON.stringify(instance, null, 2) + '\n', { mode: 0o600 })

  const { cookie: _redacted, verifyPassword: _redactedPw, ...summary } = instance
  console.log(JSON.stringify({ ok: true, ...summary }, null, 2))
}

function loadInstance(flags) {
  if (!flags.run) die('Missing --run <dir>')
  const instPath = join(resolve(flags.run), 'instance.json')
  if (!existsSync(instPath)) die(`Instance metadata missing: ${instPath}`)
  return JSON.parse(readFileSync(instPath, 'utf8'))
}

async function cmdDoctor(flags) {
  const inst = loadInstance(flags)
  const probes = resolveProbesForWave(flags.wave ?? inst.wave)
  const checks = []
  const record = (name, ok, evidence = {}) => checks.push({ name, ok, ...evidence })

  // 1. Process alive
  let alive = false
  try {
    process.kill(inst.pid, 0)
    alive = true
  } catch {}
  record('process_alive', alive, { pid: inst.pid })

  // 2. Server log clean
  const logText = existsSync(inst.logPath) ? readFileSync(inst.logPath, 'utf8') : ''
  const logHits = FATAL_LOG_PATTERNS.filter(re => re.test(logText)).map(re => re.source)
  record('server_log_clean', logHits.length === 0, { fatalPatterns: logHits })

  // 3. Web shell + __DSH_BOOT__
  const shell = await fetchWithCookie(`${inst.baseUrl}/`, { cookie: inst.cookie })
  const boot = parseBootGraph(shell.text)
  record('web_shell', shell.status === 200 && shell.text.length > 1000 && boot !== null, {
    status: shell.status,
    bytes: shell.text.length,
    bootEntries: boot?.entries?.length ?? 0,
    bootBatches: boot?.batches?.length ?? 0,
  })

  // 4. Live fetch of __DSH_BOOT__ batch scripts
  if (boot?.batches && Array.isArray(boot.batches)) {
    let failedBatches = []
    for (const batch of boot.batches) {
      const url = typeof batch === 'string' ? batch : batch?.url
      if (!url) continue
      const fullUrl = new URL(url, `${inst.baseUrl}/`).href
      const res = await fetchWithCookie(fullUrl, { cookie: inst.cookie })
      const ct = res.headers.get('content-type') || ''
      if (res.status !== 200 || res.text.length === 0 || !/javascript/i.test(ct)) {
        failedBatches.push({ url, status: res.status, ct, bytes: res.text.length })
      }
    }
    record('boot_batches_fetchable', failedBatches.length === 0, {
      batchCount: boot.batches.length,
      failedBatches,
    })
  }

  // 5. Runtime overlay probe
  const runtime = await fetchWithCookie(`${inst.baseUrl}/__verify/runtime`, { cookie: inst.cookie })
  record('runtime_probe', runtime.status === 200 && runtime.json?.ok === true, {
    status: runtime.status,
    services: runtime.json?.services ?? null,
    mountCount: runtime.json?.mounts?.length ?? 0,
    toolCount: runtime.json?.toolNames?.length ?? 0,
  })

  // 6. Per-capability probes
  const entriesById = new Map()
  for (const e of boot?.entries ?? []) {
    if (e?.id) entriesById.set(e.id, e)
  }

  for (const p of probes) {
    if (p.service) {
      const active = runtime.json?.services?.[p.service] === true
      record(`service:${p.id}`, active, { service: p.service })
    }
    if (typeof p.runtimeCheck === 'function') {
      const ok = Boolean(p.runtimeCheck(runtime.json))
      record(`runtime:${p.id}`, ok, { platform: runtime.json?.platform, keepAwakeActive: runtime.json?.keepAwakeActive })
    }
    if (p.tool) {
      const hasTool = Array.isArray(runtime.json?.toolNames) && runtime.json.toolNames.includes(p.tool)
      record(`tool:${p.id}`, hasTool, { tool: p.tool })
    }
    if (p.absentBootEntryId) {
      const absent = !entriesById.has(p.absentBootEntryId)
      record(`absent:${p.id}`, absent, { absentBootEntryId: p.absentBootEntryId })
    }
    if (p.bootEntryId) {
      const entry = entriesById.get(p.bootEntryId)
      let ok = Boolean(entry)
      let details = { bootEntryId: p.bootEntryId, present: Boolean(entry) }
      if (entry?.url) {
        const scriptUrl = new URL(entry.url, `${inst.baseUrl}/`).href
        const res = await fetchWithCookie(scriptUrl, { cookie: inst.cookie })
        const hasMarker = p.bundleContains ? res.text.includes(p.bundleContains) : true
        ok = ok && res.status === 200 && res.text.length > 0 && hasMarker
        details = { ...details, status: res.status, bytes: res.text.length, hasMarker }
      }
      record(`boot:${p.id}`, ok, details)
    }
    if (p.http) {
      const res = await fetchWithCookie(`${inst.baseUrl}${p.http.path}`, {
        method: p.http.method || 'GET',
        cookie: inst.cookie,
        origin: inst.baseUrl,
        body: p.http.body,
      })
      const expect = p.http.expectStatus ?? 200
      const bodyOk = p.http.bodyContains ? res.text.includes(p.http.bodyContains) : true
      record(`http:${p.id}`, res.status === expect && bodyOk, {
        path: p.http.path,
        status: res.status,
        expect,
        ...(p.http.bodyContains ? { bodyOk } : {}),
      })
    }
    if (p.ssePath) {
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), 3000)
      let ok = false
      let status = 0
      let ct = ''
      let sample = ''
      try {
        const resp = await fetch(`${inst.baseUrl}${p.ssePath}`, {
          headers: { Cookie: inst.cookie },
          signal: ac.signal,
        })
        status = resp.status
        ct = resp.headers.get('content-type') || ''
        const reader = resp.body?.getReader()
        if (reader) {
          const chunk = await reader.read()
          sample = chunk.value ? new TextDecoder().decode(chunk.value).slice(0, 120) : ''
          ac.abort()
        }
        ok = status === 200 && ct.includes('text/event-stream') && (sample.includes('event: ready') || sample.includes('data:') || sample.includes(': connected') || sample.startsWith(':') || sample.startsWith('retry:'))
      } catch (err) {
        if (status === 200 && ct.includes('text/event-stream') && (sample.includes('event: ready') || sample.includes('data:') || sample.includes(': connected') || sample.startsWith(':') || sample.startsWith('retry:'))) {
          ok = true
        } else {
          sample = String(err)
        }
      } finally {
        clearTimeout(timer)
      }
      record(`sse:${p.id}`, ok, { path: p.ssePath, status, ct, sample })
    }
    if (p.dshFsPath) {
      const target = join(inst.dshHome, p.dshFsPath)
      const exists = existsSync(target)
      record(`dshfs:${p.id}`, exists, { path: p.dshFsPath, exists })
    }
  }

  const passed = checks.filter(c => c.ok).length
  const failed = checks.filter(c => !c.ok)
  const report = {
    ok: failed.length === 0,
    gitHead: inst.gitHead,
    wave: flags.wave ?? inst.wave,
    passed,
    total: checks.length,
    failed,
    checks,
  }
  const proofFile = join(inst.proofDir, `doctor-wave-${String(flags.wave ?? inst.wave)}.json`)
  writeFileSync(proofFile, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
  if (!report.ok) process.exitCode = 1
}

async function cmdStop(flags) {
  const inst = loadInstance(flags)
  if (inst.proofDir === inst.runDir || inst.proofDir.startsWith(inst.runDir + '/')) {
    die('Refusing to remove runDir because proofDir is inside it.')
  }
  try {
    process.kill(-inst.pid, 'SIGTERM')
  } catch {}
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    try {
      process.kill(inst.pid, 0)
      await sleep(150)
    } catch {
      break
    }
  }
  try {
    process.kill(-inst.pid, 'SIGKILL')
  } catch {}
  rmSync(inst.runDir, { recursive: true, force: true })
  console.log(JSON.stringify({ ok: true, stoppedPid: inst.pid, proofDir: inst.proofDir, proofExists: existsSync(inst.proofDir) }))
}

async function cmdApi(flags) {
  const inst = loadInstance(flags)
  const method = String(flags.method || 'GET').toUpperCase()
  const routePath = String(flags.path || '/')
  const body = typeof flags.body === 'string' ? JSON.parse(flags.body) : undefined
  const res = await fetchWithCookie(`${inst.baseUrl}${routePath}`, {
    method,
    cookie: inst.cookie,
    origin: inst.baseUrl,
    body,
  })
  if (typeof flags.out === 'string') {
    const outPath = join(inst.proofDir, flags.out)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, res.text)
  }
  const expect = flags['expect-status'] !== undefined ? Number(flags['expect-status']) : undefined
  const ok = expect === undefined ? res.status < 400 : res.status === expect
  console.log(JSON.stringify({ ok, status: res.status, json: res.json, textPreview: res.text.slice(0, 300) }, null, 2))
  if (!ok) process.exitCode = 1
}

function cmdFsRead(flags) {
  const inst = loadInstance(flags)
  const rel = String(flags.path || '')
  const target = resolve(inst.dshHome, rel)
  if (!target.startsWith(inst.dshHome + '/')) die('Path escapes isolated DSH_HOME')
  const content = readFileSync(target, 'utf8')
  if (typeof flags.out === 'string') {
    const outPath = join(inst.proofDir, flags.out)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, content)
  }
  console.log(content)
}

function cmdFsList(flags) {
  const inst = loadInstance(flags)
  const rel = String(flags.path || 'fs')
  const target = resolve(inst.dshHome, rel)
  if (target !== inst.dshHome && !target.startsWith(inst.dshHome + '/')) die('Path escapes isolated DSH_HOME')
  if (!existsSync(target)) {
    console.log('[]')
    return
  }
  const out = []
  const walk = dir => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else out.push({ path: full.slice(inst.dshHome.length + 1), size: statSync(full).size })
    }
  }
  walk(target)
  console.log(JSON.stringify(out, null, 2))
}

const { cmd, flags } = parseArgs(process.argv)
if (cmd === 'start') await cmdStart(flags)
else if (cmd === 'doctor') await cmdDoctor(flags)
else if (cmd === 'stop') await cmdStop(flags)
else if (cmd === 'api') await cmdApi(flags)
else if (cmd === 'fs-read') cmdFsRead(flags)
else if (cmd === 'fs-list') cmdFsList(flags)
else die(`Unknown command: ${String(cmd)}. Expected: start | doctor | api | fs-read | fs-list | stop`)
