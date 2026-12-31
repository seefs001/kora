#!/usr/bin/env node
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const READ_TOOLS = new Set([
  'Read',
  'read',
  'read_file',
  'View',
  'view',
  'board_read',
])

const MUTATING_TOOLS = new Set([
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'Shell',
  'Terminal',
  'write',
  'write_file',
  'edit',
  'edit_file',
  'str_replace_editor',
  'patch',
  'apply_patch',
  'replace',
  'bash',
  'shell',
  'run_command',
  'terminal',
])

async function readStdin() {
  if (process.stdin.isTTY) return ''
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

function stripReadInlineSelectors(rawPath) {
  const trimmed = String(rawPath ?? '').trim()
  if (!trimmed) return ''
  return trimmed
    .replace(/\?\$.*$/, '')
    .replace(/:(?:\d+.*|tail=.*|-\d+|conflicts)$/i, '')
}

function expandHome(rawPath) {
  if (typeof rawPath !== 'string') return ''
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/')) return `${homedir()}${trimmed.slice(1)}`
  return trimmed
}

async function normalizePath(rawPath, baseDir = process.cwd()) {
  const expanded = expandHome(rawPath)
  if (!expanded) return ''
  const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(baseDir, expanded)
  try {
    return await realpath(abs)
  } catch {
    return abs.replace(/\/+$/, '') || '/'
  }
}

function safeSessionFilename(sessionId) {
  return String(sessionId ?? '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'session'
}

async function readSessionAck(sessionFilePath, taskId) {
  try {
    const raw = await readFile(sessionFilePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.activeTaskId !== taskId) return null
    return {
      boundSpecRev: Number.isInteger(parsed.boundSpecRev) ? parsed.boundSpecRev : null,
      warnEmitted: parsed.warnEmitted === true,
    }
  } catch {
    return null
  }
}

async function writeSessionAck(sessionFilePath, sessionId, binding) {
  const safeId = safeSessionFilename(sessionId)
  const payload = {
    activeTaskId: binding.taskId,
    boundSpecRev: binding.publishedSpecRev,
    warnEmitted: false,
    updatedAt: Date.now(),
    ...(safeId !== sessionId ? { sessionId } : {}),
  }
  const tmpPath = `${sessionFilePath}.tmp.${process.pid}.${Date.now()}`
  try {
    await mkdir(dirname(sessionFilePath), { recursive: true })
    await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    await rename(tmpPath, sessionFilePath)
  } catch {}
}

function matchSessionBinding(sessions, { sessionId }) {
  if (!sessions || typeof sessions !== 'object') return null
  const envSid = typeof process.env.DSH_SESSION_ID === 'string' ? process.env.DSH_SESSION_ID.trim() : ''
  for (const candidate of [envSid, sessionId]) {
    if (candidate && sessions[candidate]?.binding) {
      return { sessionId: candidate, binding: sessions[candidate].binding }
    }
  }
  return null
}

async function main() {
  const rawInput = await readStdin()
  if (!rawInput) process.exit(0)
  let payload
  try {
    payload = JSON.parse(rawInput)
  } catch {
    process.exit(0)
  }
  if (!payload || typeof payload !== 'object') process.exit(0)

  const toolName = typeof payload.tool_name === 'string'
    ? payload.tool_name.trim()
    : (typeof payload.toolName === 'string' ? payload.toolName.trim() : '')
  if (!toolName) process.exit(0)

  const dshHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim()
    ? expandHome(process.env.DSH_HOME.trim())
    : join(homedir(), '.dsh')
  const runtimePath = join(dshHome, 'ro', 'board', 'runtime.json')

  let runtimeDoc
  try {
    runtimeDoc = JSON.parse(await readFile(runtimePath, 'utf8'))
  } catch {
    process.exit(0)
  }

  const sessionId = typeof payload.session_id === 'string'
    ? payload.session_id.trim()
    : (typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '')
  const cwd = typeof payload.cwd === 'string' && payload.cwd.trim() ? payload.cwd.trim() : process.cwd()

  const matched = matchSessionBinding(runtimeDoc?.sessions, { sessionId })
  const binding = matched?.binding ?? null
  if (!binding || binding.stale !== true || binding.staleGate !== 'block' || binding.warnEmitted !== true) {
    process.exit(0)
  }

  const sessionFilePath = join(dshHome, 'fs', 'board', 'sessions', `${safeSessionFilename(matched.sessionId)}.json`)
  const diskAck = await readSessionAck(sessionFilePath, binding.taskId)
  if (diskAck && Number.isInteger(diskAck.boundSpecRev) && diskAck.boundSpecRev >= binding.publishedSpecRev) {
    process.exit(0)
  }

  const toolInput = payload.tool_input && typeof payload.tool_input === 'object'
    ? payload.tool_input
    : (payload.toolInput && typeof payload.toolInput === 'object' ? payload.toolInput : {})

  if (READ_TOOLS.has(toolName)) {
    if (toolName === 'board_read') {
      const ref = toolInput.task ?? toolInput.taskId
      if (toolInput.action === 'get' && (ref === binding.taskId || ref === binding.identifier)) {
        await writeSessionAck(sessionFilePath, matched.sessionId, binding)
        process.exit(0)
      }
    }
    const rawPath = typeof toolInput.file_path === 'string'
      ? toolInput.file_path
      : (typeof toolInput.path === 'string'
          ? toolInput.path
          : (typeof toolInput.filePath === 'string'
              ? toolInput.filePath
              : (typeof toolInput.Path === 'string' ? toolInput.Path : '')))
    const strippedPath = stripReadInlineSelectors(rawPath)
    if (strippedPath && binding.taskPath) {
      const [resolvedTarget, resolvedTask] = await Promise.all([
        normalizePath(strippedPath, cwd),
        normalizePath(binding.taskPath, cwd),
      ])
      if (resolvedTarget && resolvedTarget === resolvedTask) {
        await writeSessionAck(sessionFilePath, matched.sessionId, binding)
        process.exit(0)
      }
    }
    process.exit(0)
  }

  if (!MUTATING_TOOLS.has(toolName)) {
    process.exit(0)
  }

  const reason = `STALE_SPEC: Task ${binding.identifier} spec changed (@${binding.boundSpecRev} -> @${binding.publishedSpecRev}). Read ${binding.taskPath} first to sync latest requirements and unlock editing.`
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  })}\n`)
  process.exit(2)
}

main().catch(() => process.exit(0))
