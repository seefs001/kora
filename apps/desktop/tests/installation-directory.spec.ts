import { describe, expect, it } from 'vitest'
import { installationDirectoryEnvironment } from '../src/installation-directory.ts'

describe('Desktop installation directory', () => {
  it('names the executable directory of the installed Windows application', () => {
    expect(installationDirectoryEnvironment('win32', true, 'D:\\Kora\\Kora.exe'))
      .toEqual({ DSH_DESKTOP_INSTALLATION_DIRECTORY: 'D:\\Kora' })
  })

  it.each([
    ['a Windows development run', 'win32', false, 'C:\\repo\\node_modules\\electron\\dist\\electron.exe'],
    ['the installed macOS application', 'darwin', true, '/Applications/Kora.app/Contents/MacOS/Kora'],
    ['the installed Linux application', 'linux', true, '/opt/Kora/kora'],
  ] as const)('names no directory for %s', (_case, platform, packaged, executable) => {
    expect(installationDirectoryEnvironment(platform, packaged, executable)).toEqual({})
  })
})
