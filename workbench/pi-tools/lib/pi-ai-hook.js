import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createModels } from '@earendil-works/pi-ai/models'

const KEY = Symbol.for('dsh-plugins.pi-ai-request-transforms')
const VERSION = 1

async function readPiAiVersion() {
  try {
    let dir = dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-ai/models')))
    for (;;) {
      try {
        const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
        if (pkg?.name === '@earendil-works/pi-ai' && typeof pkg.version === 'string') return pkg.version
      } catch {}
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {}
  return 'unknown'
}

async function install() {
  const piAiVersion = await readPiAiVersion()
  if (typeof createModels !== 'function') throw new Error(`pi-ai ${piAiVersion} has no createModels()`)
  const prototype = Object.getPrototypeOf(createModels())
  const original = prototype?.streamSimple
  if (typeof original !== 'function') throw new Error(`pi-ai ${piAiVersion} Models has no streamSimple()`)
  const manifest = { version: piAiVersion }
  const transforms = new Set()
  prototype.streamSimple = function streamSimple(model, context, options) {
    let request = { model, context, options }
    for (const transform of transforms) {
      try {
        request = transform(request) ?? request
      } catch (error) {
        console.warn('[dsh-plugins] pi-ai request transform failed:', error)
      }
    }
    return original.call(this, request.model, request.context, request.options)
  }
  return { version: VERSION, piAi: manifest.version, transforms }
}

export async function addPiAiRequestTransform(transform) {
  globalThis[KEY] ??= install()
  let registry
  try {
    registry = await globalThis[KEY]
  } catch (error) {
    globalThis[KEY] = undefined
    throw error
  }
  if (registry.version !== VERSION) throw new Error(`incompatible pi-ai hook version ${registry.version}`)
  registry.transforms.add(transform)
  return { piAi: registry.piAi, remove: () => registry.transforms.delete(transform) }
}
