import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Config, executable, machineOf, resolveDeployment, type Machine } from '../src/deployment.ts'

const win32 = process.platform === 'win32'
let dir: string
let path: string

function writeNodeCli(basePath: string, jsBody: string): string {
  const script = `${basePath}.mjs`
  writeFileSync(script, jsBody)
  if (win32) {
    const cmd = `${basePath}.cmd`
    writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
    return cmd
  }
  writeFileSync(basePath, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(basePath, 0o755)
  return basePath
}

const minimal = (overrides: Record<string, unknown> = {}) => ({ stateDir: join(dir, 'state'), ...overrides })
const machine = (overrides: Partial<Machine> = {}): Machine => ({ ...machineOf(Config(minimal())), ...overrides })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deployment-'))
  mkdirSync(join(dir, 'bin'))
  mkdirSync(join(dir, 'state', 'worker-bin'), { recursive: true })
  path = [join(dir, 'state-link', 'worker-bin'), `${join(dir, 'state', 'worker-bin')}${win32 ? '\\' : '/'}`, join(dir, 'bin'), process.env.PATH ?? ''].join(delimiter)
  writeNodeCli(join(dir, 'bin', 'sample-cli'), 'console.log("ok")')
  // Stale worker shims with the same binary name must be skipped regardless of PATH normalization or symlinks.
  writeNodeCli(join(dir, 'state', 'worker-bin', 'sample-cli'), 'process.exit(1)')
  symlinkSync(join(dir, 'state'), join(dir, 'state-link'), win32 ? 'junction' : 'dir')
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('configuration schema', () => {
  it('defaults stateDir from fallback when omitted, requires an absolute path, and reads limits through references', () => {
    expect(() => machineOf(Config({}))).toThrow('stateDir must be an absolute path')
    expect(machineOf(Config({}), join(dir, 'fallback')).stateDir).toBe(join(dir, 'fallback'))
    const read = machineOf(Config({ stateDir: join(dir, 'state') }))
    expect({ ...read, promptMaxChars: read.promptMaxChars.get(), admissionContextMaxPages: read.admissionContextMaxPages.get(),
      admissionContextTimeoutMs: read.admissionContextTimeoutMs.get() })
      .toEqual({ stateDir: join(dir, 'state'), promptMaxChars: 100000, admissionContextMaxPages: 10, admissionContextTimeoutMs: 15000 })
    expect(() => Config(minimal({ stateDir: 'relative/dir' }))).toThrow()
    expect(() => Config(minimal({ stateDir: '~/dir' }))).toThrow()
  })
  it('rejects unknown configuration keys', () => {
    const raw = minimal({ repositoryPath: '/srv/widgets', extra: 1 })
    expect(() => machineOf(Config(raw))).toThrow('keys it does not use: repositoryPath, extra;')
  })
})

describe('setup', () => {
  it('resolves deployment state and resolves executables skipping worker shims', async () => {
    const deployment = await resolveDeployment(machine())
    expect(deployment.stateDir).toBe(join(dir, 'state'))
    expect(executable('sample-cli', path, join(dir, 'state', 'worker-bin'))).toBe(join(dir, 'bin', win32 ? 'sample-cli.cmd' : 'sample-cli'))
    expect(() => executable('bin/sample-cli', join(dir, 'bin'))).toThrow('bin/sample-cli must be a command name or an absolute path')
    expect(() => executable('nothing-here', join(dir, 'bin'))).toThrow('nothing-here is not an executable file on PATH')
  })
})
