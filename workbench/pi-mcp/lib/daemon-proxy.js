export const MCP_PLACEMENTS = ['hub', 'daemon']

function cleanStr(value, maxLen = 128) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, maxLen)
}

function cleanTags(value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const item of value) {
    const t = cleanStr(item, 48)
    if (!t) continue
    const k = t.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(t)
    if (out.length >= 16) break
  }
  return out
}

export function parsePlacementFields(raw) {
  if (!raw || typeof raw !== 'object') return { placement: 'hub', machineId: null, machineTags: [], explicit: false }
  let placement = null
  let machineId = cleanStr(raw.machineId, 128) || null
  const machineTags = cleanTags(raw.machineTags)

  if (typeof raw.scope === 'string' && raw.scope.trim()) {
    const scope = raw.scope.trim()
    if (scope === 'hub') {
      placement = 'hub'
    } else if (scope === 'daemon') {
      placement = 'daemon'
    } else if (scope.startsWith('daemon:')) {
      placement = 'daemon'
      const fromScope = cleanStr(scope.slice('daemon:'.length), 128)
      if (fromScope && !machineId) machineId = fromScope
    } else {
      throw new Error(`unsupported scope "${scope}" (expected "hub" or "daemon:<machineId>")`)
    }
  }

  if (raw.placement !== undefined) {
    const p = cleanStr(raw.placement, 32)
    if (!MCP_PLACEMENTS.includes(p)) {
      throw new Error(`unsupported placement "${String(raw.placement)}" (expected "hub" or "daemon")`)
    }
    placement = p
  }

  const explicit = placement !== null || machineId !== null || machineTags.length > 0
  if (!placement) placement = (machineId || machineTags.length > 0) ? 'daemon' : 'hub'

  return { placement, machineId, machineTags, explicit }
}
