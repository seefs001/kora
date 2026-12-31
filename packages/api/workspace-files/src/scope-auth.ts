/**
 * Session scope resolution and host/directory authorization for workspace file and directory RPCs.
 * This module is the sole backend location that reads `workingDirectory.host(session)`,
 * `workingDirectoryHost`, and `sandboxPolicy` for workspace scope authorization.
 * @module @deepseek-ai/dsh-api-workspace-files/scope-auth
 */

import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory'
import { workspaceDescent } from './descent.ts'
import type { WorkspaceLocation } from './types.ts'

/** Verified execution host that an authorized file or directory operation targets. */
export type WorkspaceFileHost =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host'; readonly id: string }

/** One authorized (host, rootDir) binding of a Session. */
export interface WorkspaceRootBinding {
  /** Verified execution host for this binding. */
  readonly host: WorkspaceFileHost
  /** Authorized absolute directory root on `host`. */
  readonly rootDir: string
}

/** Authorized filesystem context resolved from a SessionId at the lookup gate. */
export interface WorkspaceFileScope {
  /** Session identity received on the wire. */
  readonly sessionId: SessionId
  /** Authorized (host, rootDir) bindings for this Session. */
  readonly roots: readonly WorkspaceRootBinding[]
}

/** The byte no path or text page may carry. */
export const NUL = String.fromCharCode(0)

const DSH_FS_URI_RE = /^dshfs:\/\/(fs|ro|run)(?:\/(.*))?$/u
const HUB_DSH_FS_PREFIX_RE = /^\/__dsh_hub__\/(fs|ro|run)(?:\/(.*))?$/u
const TILDE_DSH_FS_RE = /^~[/\\]\.dsh[/\\](fs|ro|run)(?:[/\\](.*))?$/u

/** Physical resolution of a Hub-authoritative DSH-FS URI or `~/.dsh/{fs,ro,run}` path. */
export interface ResolvedSpecialPath {
  readonly kind: 'dshfs'
  readonly areaRoot: string
  readonly path: string
}

function resolveDshFsAreaRoot(ctx: Context, area: 'fs' | 'ro' | 'run'): string {
  const dshFs = (ctx as unknown as { readonly get?: (key: string) => unknown }).get?.('dshFs') as
    | { readonly roots?: { readonly fsRoot?: string; readonly roRoot?: string; readonly runRoot?: string } }
    | undefined
  const configured = area === 'fs'
    ? dshFs?.roots?.fsRoot
    : area === 'ro'
      ? dshFs?.roots?.roRoot
      : dshFs?.roots?.runRoot
  if (typeof configured === 'string' && configured.trim().length > 0) return resolve(configured)
  const envHome = process.env['DSH_HOME']
  const dshHome = typeof envHome === 'string' && envHome.trim().length > 0
    ? resolve(envHome)
    : join(homedir(), '.dsh')
  return join(dshHome, area)
}

function isWithinLocalRoot(rootDir: string, targetPath: string): boolean {
  const rel = relative(rootDir, targetPath)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function resolveExistingAncestorRealpath(targetPath: string): string {
  let cursor = targetPath
  while (!existsSync(cursor)) {
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return existsSync(cursor) ? realpathSync(cursor) : cursor
}

/**
 * Translate a `dshfs://(fs|ro|run)/...` URI, `/__dsh_hub__/(fs|ro|run)/...` virtual path,
 * or local `~/...` home-relative path into a verified Hub physical path.
 * @param ctx - Host context carrying optional `dshFs` root overrides.
 * @param rawPath - Wire path or DSH-FS URI.
 * @param sessionId - Optional owning Session ID used to expand `dshfs://run/(scratch|view)/...`.
 * @param pathField - Request field name for bad-request errors.
 * @returns Resolved physical Hub path, or `undefined` for ordinary workspace paths.
 */
export function resolveSpecialHubPath(
  ctx: Context,
  rawPath: string,
  sessionId?: string,
  pathField = 'path',
): ResolvedSpecialPath | undefined {
  if (rawPath.includes(NUL)) {
    throw new RemoteError('gateway/bad-request', `${pathField} must be an absolute path`, {})
  }
  const dshMatch = DSH_FS_URI_RE.exec(rawPath) ?? HUB_DSH_FS_PREFIX_RE.exec(rawPath) ?? TILDE_DSH_FS_RE.exec(rawPath)
  if (dshMatch !== null) {
    const area = dshMatch[1] as 'fs' | 'ro' | 'run'
    const rawRest = (dshMatch[2] ?? '').replace(/\\/gu, '/')
    const segments: string[] = []
    for (const part of rawRest.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') {
        throw new RemoteError('gateway/bad-request', `${pathField} contains invalid DSH-FS traversal`, {})
      }
      segments.push(part)
    }
    const areaRoot = resolveDshFsAreaRoot(ctx, area)
    const canonicalAreaRoot = existsSync(areaRoot) ? realpathSync(areaRoot) : areaRoot
    let relSegments = segments
    if (area === 'run' && (segments[0] === 'scratch' || segments[0] === 'view')) {
      const safeSession = typeof sessionId === 'string' && sessionId.trim().length > 0
        ? sessionId.trim().replace(/[^A-Za-z0-9._-]+/gu, '_')
        : ''
      if (safeSession.length === 0) {
        throw new RemoteError('gateway/bad-request', `${pathField} requires a Session scope for dshfs://run/`, {})
      }
      relSegments = [safeSession, ...segments]
    }
    const joined = relSegments.length > 0 ? resolve(canonicalAreaRoot, ...relSegments) : canonicalAreaRoot
    if (!isWithinLocalRoot(canonicalAreaRoot, joined)) {
      throw new RemoteError('workspace-file/outside-workspace', `"${rawPath}" is outside DSH-FS`, { path: rawPath })
    }
    const ancestorReal = resolveExistingAncestorRealpath(joined)
    if (existsSync(areaRoot) && !isWithinLocalRoot(canonicalAreaRoot, ancestorReal)) {
      throw new RemoteError('workspace-file/outside-workspace', `"${rawPath}" is outside DSH-FS`, { path: rawPath })
    }
    return { kind: 'dshfs', areaRoot: canonicalAreaRoot, path: joined }
  }
  return undefined
}

/** Refuse a wire path that is not absolute in POSIX, Windows drive, or UNC syntax, or that carries a NUL byte. */
function assertAbsolutePath(path: string, name: string): void {
  const absolute = path.startsWith('/') || path.startsWith('\\\\') || /^[A-Za-z]:[/\\]/u.test(path)
  if (!absolute || path.includes(NUL)) {
    throw new RemoteError('gateway/bad-request', `${name} must be an absolute path`, {})
  }
}

/** Bind a resolved local root, or the execution host's own directory when one is recorded. */
function rootBinding(localRoot: string, host: WorkingDirectoryHost | null | undefined): WorkspaceRootBinding {
  if (host == null) return { host: { kind: 'local' }, rootDir: localRoot }
  return { host: { kind: 'exec-host', id: host.id }, rootDir: host.cwd }
}

function verifiedSnapshot(snapshot: ProjectionSnapshot, eventCount: number): boolean {
  return (['workingDirectory', 'workingDirectoryHost'] as const).every((key) => {
    const meta = snapshot.meta[key]
    return Object.hasOwn(snapshot.values, key) && meta?.error !== true && (meta?.seq ?? snapshot.asOfSeq) >= eventCount - 1
  })
}

/**
 * Resolve a Session's authoritative execution host and workspace root without activating an Agent.
 * Live Sessions read `sandboxPolicy` and `workingDirectory.host(live)`; stored Sessions trust the
 * projection cache only when `eventCount` is present and both `workingDirectory` and
 * `workingDirectoryHost` cover all stored events, otherwise lease a revision-checked
 * Session observation, and reject with `workspace-file/host-unavailable` when authority cannot be verified.
 */
async function sessionRootOf(
  ctx: Context,
  sessionId: SessionId,
  signal?: AbortSignal,
): Promise<WorkspaceRootBinding | undefined> {
  const live = ctx.get('sessions')?.get(sessionId)
  if (live !== undefined) {
    const workspaceRoot = ctx.sandboxPolicy.resolve({ session: live }).workspaceRoot
    const workingDirectory = ctx.get('workingDirectory')
    if (workingDirectory !== undefined) return rootBinding(workspaceRoot, workingDirectory.host(live))
    if (live.seq === 0) return rootBinding(workspaceRoot, null)
    throw unverifiedHost()
  }
  const stored = await ctx.get('sessionPersistence')?.stat(sessionId, signal === undefined ? undefined : { signal })
  if (stored === undefined) return undefined
  const fallbackRoot = stored.header.cwd ?? ctx.sandboxPolicy.workspaceRoot
  if (stored.eventCount === 0) return rootBinding(fallbackRoot, null)

  if (stored.eventCount !== undefined) {
    const cached = ctx.get('sessionProjections')?.getProjectionsFromCache(stored.header, ['workingDirectory', 'workingDirectoryHost'])
    if (cached !== undefined && verifiedSnapshot(cached, stored.eventCount)) {
      return rootBinding(cached.values.workingDirectory ?? fallbackRoot, cached.values.workingDirectoryHost)
    }
  }
  const query = ctx.get('sessionQuery')
  if (query !== undefined) {
    try {
      using observation = await query.observeSession(sessionId, signal === undefined ? {} : { signal })
      const snapshot = observation.projections
      if (snapshot !== undefined && verifiedSnapshot(snapshot, observation.cursor + 1)) {
        const root = snapshot.values.workingDirectory ?? observation.header.cwd ?? ctx.sandboxPolicy.workspaceRoot
        return rootBinding(root, snapshot.values.workingDirectoryHost)
      }
    } catch (error: unknown) {
      if (signal?.aborted) throw error
      // An unreadable observation cannot grant either local or remote access.
    }
  }
  throw unverifiedHost()
}

function unverifiedHost(): RemoteError {
  return new RemoteError('workspace-file/host-unavailable', 'Session execution host could not be verified', {})
}

/** Whether a root binding belongs to the requested hostId (`undefined` for local). */
function matchesHost(host: WorkspaceFileHost, hostId: string | undefined): boolean {
  return hostId === undefined ? host.kind === 'local' : host.kind === 'exec-host' && host.id === hostId
}

/** Host filesystem operations required to resolve and confine directory targets. */
export type DirectoryAuthFs = Pick<FileSystem, 'resolve' | 'processPath'>

/** Options for directory-mode authorization, confining `location.path` to authorized roots on `fs`. */
export interface DirectoryAuthOptions {
  /** Host filesystem used to resolve the target and authorized roots. */
  readonly fs: DirectoryAuthFs
  /** Caller cancellation forwarded to path resolution. */
  readonly signal: AbortSignal
  /** Pre-resolved target on `fs`; when omitted, `location.path` is resolved on `fs`. */
  readonly target?: FsTarget
}

/** Verified host, resolved directory target, and workspace-relative path from directory-mode authorization. */
export interface AuthorizedDirectory {
  /** Verified execution host for the authorized location. */
  readonly host: WorkspaceFileHost
  /** Resolved directory target on `host`. */
  readonly target: FsTarget
  /** `/`-joined path relative to the most specific matching authorized root, or empty string for the root itself. */
  readonly workspacePath: string
}

/** Verify `location.hostId` and `location.path`, returning the matched host and its authorized roots. */
function matchAuthorizedHost(
  scope: WorkspaceFileScope,
  location: WorkspaceLocation,
  pathField: string,
): { readonly host: WorkspaceFileHost; readonly rootDirs: readonly string[] } {
  const { hostId } = location
  if (hostId !== undefined && (hostId.length === 0 || hostId.includes(NUL))) {
    throw new RemoteError('gateway/bad-request', 'hostId must be a non-empty string when provided', {})
  }
  const matched = scope.roots.filter(binding => matchesHost(binding.host, hostId))
  const first = matched[0]
  if (first === undefined) {
    throw new RemoteError(
      'workspace-file/host-not-authorized',
      hostId === undefined
        ? 'Local host is not authorized for this Session'
        : `Execution host "${hostId}" is not authorized for this Session`,
      hostId === undefined ? {} : { host: hostId },
    )
  }
  assertAbsolutePath(location.path, pathField)
  return { host: first.host, rootDirs: matched.map(binding => binding.rootDir) }
}

/**
 * `/`-joined path of `targetPath` below `rootPath`, compared in the path syntax of the host that resolved both.
 * Empty for the root; undefined outside it or when `rootPath` is not absolute.
 */
function relativeWorkspacePath(rootPath: string, targetPath: string): string | undefined {
  const paths = rootPath.startsWith('/') ? posix : win32
  if (!paths.isAbsolute(rootPath)) return undefined
  const rel = paths.relative(rootPath, targetPath)
  if (rel === '..' || rel.startsWith(`..${paths.sep}`) || paths.isAbsolute(rel)) return undefined
  return rel.split(paths.sep).join('/')
}

/**
 * Verify `target` lies inside at least one resolved authorized root (or descends from it via symlink)
 * and return its workspace path. Nested roots resolve to the most specific one, whose path is shortest.
 */
function confineTargetToRoots(
  fs: Pick<FileSystem, 'processPath'>,
  roots: readonly FsTarget[],
  target: FsTarget,
  requestedPath: string,
): string {
  const targetPath = fs.processPath(target)
  let best: string | undefined
  for (const root of roots) {
    const workspacePath = relativeWorkspacePath(fs.processPath(root), targetPath)
      ?? workspaceDescent(root.displayPath, target.displayPath)
    if (workspacePath !== undefined && (best === undefined || workspacePath.length < best.length)) {
      best = workspacePath
    }
  }
  if (best === undefined) {
    throw new RemoteError('workspace-file/outside-workspace', `"${requestedPath}" is outside the workspace`, { path: requestedPath })
  }
  return best
}

async function authorizeDirectory(
  scope: WorkspaceFileScope,
  location: WorkspaceLocation,
  options: DirectoryAuthOptions,
): Promise<AuthorizedDirectory> {
  const { host, rootDirs } = matchAuthorizedHost(scope, location, 'path')
  const { fs, signal } = options
  const target = options.target ?? await fs.resolve(location.path, { signal })
  const roots: FsTarget[] = []
  for (const rootDir of rootDirs) {
    roots.push(await fs.resolve(rootDir, { signal }))
  }
  const workspacePath = confineTargetToRoots(fs, roots, target, location.path)
  return { host, target, workspacePath }
}

/**
 * Authorize a file location's host and validate that `location.path` is an absolute path.
 * @param scope - Authorized Session filesystem context resolved at the lookup gate.
 * @param location - Wire host and absolute path coordinates.
 * @param pathField - Request field named when `location.path` fails the absolute-path check.
 * @returns Verified execution host for the authorized location.
 */
export function authorizeLocation(
  scope: WorkspaceFileScope,
  location: WorkspaceLocation,
  pathField?: string,
): WorkspaceFileHost
/**
 * Authorize a directory location's host and absolute path, resolve `location.path` (when
 * `options.target` is omitted) and the authorized roots on `options.fs`, and confine the target
 * to those roots.
 * @param scope - Authorized Session filesystem context resolved at the lookup gate.
 * @param location - Wire host and absolute path coordinates.
 * @param options - Host filesystem, cancellation signal, and optional pre-resolved target.
 * @returns Verified execution host, resolved directory target, and workspace-relative path.
 */
export function authorizeLocation(
  scope: WorkspaceFileScope,
  location: WorkspaceLocation,
  options: DirectoryAuthOptions,
): Promise<AuthorizedDirectory>
export function authorizeLocation(
  scope: WorkspaceFileScope,
  location: WorkspaceLocation,
  pathFieldOrOptions: string | DirectoryAuthOptions = 'path',
): WorkspaceFileHost | Promise<AuthorizedDirectory> {
  if (typeof pathFieldOrOptions === 'string') {
    return matchAuthorizedHost(scope, location, pathFieldOrOptions).host
  }
  return authorizeDirectory(scope, location, pathFieldOrOptions)
}

/**
 * Lookup resolver for `workspaceFileScope`.
 * Verifies the Session exists (live or cold) and resolves its authorized `(host, rootDir)` bindings.
 * @param ctx - Host context carrying Session, sandbox policy, and optional working-directory services.
 * @param sessionId - Wire Session identity.
 * @param signal - Optional cancellation for cold-Session reads.
 * @returns The authorized Session scope, or `undefined` when no live or stored Session exists.
 */
export async function resolveWorkspaceFileScope(
  ctx: Context,
  sessionId: SessionId,
  signal?: AbortSignal,
): Promise<WorkspaceFileScope | undefined> {
  const root = await sessionRootOf(ctx, sessionId, signal)
  return root === undefined ? undefined : { sessionId, roots: [root] }
}
