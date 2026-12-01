import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Config, executable, machineOf, resolveDeployment, resolveFeishuBot, type Machine, type Probe } from '../src/deployment.ts'

const exec = promisify(execFile)
const win32 = process.platform === 'win32'
let dir: string
let path: string

/** Write a cross-platform fake CLI backed by Node.js (plus `.cmd` wrapper on Windows). */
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

/** Fake lark-cli JS body returning canned auth, strict-mode, and bot info responses. */
const lark = (status: object, mode = 'bot', bot: object = { bot: { open_id: 'ou_bot', app_name: 'Widgets Bot' }, code: 0 }): string => `
const cmd = process.argv.slice(2).join(' ')
if (cmd === 'auth status') console.log(${JSON.stringify(JSON.stringify(status))})
else if (cmd === 'config strict-mode') console.log(${JSON.stringify(`strict-mode: ${mode} (source: profile)`)})
else if (cmd === 'api GET /open-apis/bot/v3/info --as bot --format ndjson') console.log(${JSON.stringify(JSON.stringify(bot))})
else process.exit(1)
`
const minimal = (overrides: Record<string, unknown> = {}) => ({ stateDir: join(dir, 'state'), ...overrides })
const machine = (overrides: Partial<Machine> = {}): Machine => ({ ...machineOf(Config(minimal())), ...overrides })
const probe: Probe = async (argv, extraEnv) => {
  const [program, ...args] = argv
  const cmdBatch = win32 && /\.(?:cmd|bat)$/i.test(program!)
  const [file, finalArgs] = cmdBatch ? ['cmd.exe', ['/d', '/c', program!, ...args]] : [program!, args]
  return (await exec(file, finalArgs, { env: { ...process.env, PATH: path, HOME: dir, ...extraEnv } })).stdout
}
const setupError = (place: string, code: string, values: Record<string, unknown> = {}) => expect.objectContaining({ place, code, values: expect.objectContaining(values) })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deployment-'))
  mkdirSync(join(dir, 'bin'))
  mkdirSync(join(dir, 'state', 'worker-bin'), { recursive: true })
  path = [join(dir, 'state-link', 'worker-bin'), `${join(dir, 'state', 'worker-bin')}${win32 ? '\\' : '/'}`, join(dir, 'bin'), process.env.PATH ?? ''].join(delimiter)
  writeNodeCli(join(dir, 'bin', 'lark-cli'), lark({ appId: 'cli_bot', brand: 'lark', identities: { bot: { status: 'ready' } } }))
  // Stale worker shims with the same binary name must be skipped regardless of PATH normalization or symlinks.
  writeNodeCli(join(dir, 'state', 'worker-bin', 'lark-cli'), 'process.exit(1)')
  symlinkSync(join(dir, 'state'), join(dir, 'state-link'), win32 ? 'junction' : 'dir')
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

// Setup spawns CLI subprocesses that can take several seconds when tests run in parallel.
vi.setConfig({ testTimeout: 30_000 })

describe('configuration schema', () => {
  it('defaults stateDir from fallback when omitted, requires an absolute path, and reads limits through references', () => {
    expect(() => machineOf(Config({}))).toThrow('stateDir must be an absolute path')
    expect(machineOf(Config({}), join(dir, 'fallback')).stateDir).toBe(join(dir, 'fallback'))
    const read = machineOf(Config({ stateDir: join(dir, 'state') }))
    // Limits are volatile references that the loader updates in place and callers read when used.
    expect({ ...read, promptMaxChars: read.promptMaxChars.get(), admissionContextMaxPages: read.admissionContextMaxPages.get(),
      admissionContextTimeoutMs: read.admissionContextTimeoutMs.get() })
      .toEqual({ stateDir: join(dir, 'state'), promptMaxChars: 100000, admissionContextMaxPages: 10, admissionContextTimeoutMs: 15000 })
    expect(() => Config(minimal({ stateDir: 'relative/dir' }))).toThrow()
    expect(() => Config(minimal({ stateDir: '~/dir' }))).toThrow()
  })
  it('names keys the configuration does not define, and where the values of older keys live now', () => {
    const raw = minimal({ repositoryPath: '/srv/widgets', blockedCommands: [], author: { name: 'Alice' }, extra: 1 })
    expect(() => machineOf(Config(raw))).toThrow('keys it does not use: repositoryPath (now in the prepare command of the Execution settings), blockedCommands (now in the Execution settings), author (now prompt text), extra;')
  })
})

describe('setup', () => {
  it('resolves a deployment without external accounts and resolves executables skipping worker shims', async () => {
    const deployment = await resolveDeployment(machine())
    expect(deployment.stateDir).toBe(join(dir, 'state'))
    expect(deployment).not.toHaveProperty('feishu')
    expect(executable('lark-cli', path, join(dir, 'state', 'worker-bin'))).toBe(join(dir, 'bin', win32 ? 'lark-cli.cmd' : 'lark-cli'))
    expect(() => executable('bin/lark-cli', join(dir, 'bin'))).toThrow('bin/lark-cli must be a command name or an absolute path')
    expect(() => executable('nothing-here', join(dir, 'bin'))).toThrow('nothing-here is not an executable file on PATH')
  })
  it('reads the Feishu bot from a bot-only lark-cli, or finds none when the Feishu Source names no CLI', async () => {
    expect(await resolveFeishuBot(machine(), {}, probe, path)).toBeUndefined()
    expect(await resolveFeishuBot(machine(), { cli: 'lark-cli' }, probe, path)).toEqual({
      cli: join(dir, 'bin', win32 ? 'lark-cli.cmd' : 'lark-cli'), appId: 'cli_bot', brand: 'lark', botId: 'ou_bot', name: 'Widgets Bot',
    })
    const refuses = async (code: string, values: Record<string, unknown> = {}) =>
      expect(resolveFeishuBot(machine(), { cli: 'lark-cli' }, probe, path)).rejects.toEqual(setupError('feishu', code, values))
    writeNodeCli(join(dir, 'bin', 'lark-cli'), lark({ identities: { bot: { status: 'ready' } } }))
    await refuses('feishuNoApp')
    writeNodeCli(join(dir, 'bin', 'lark-cli'), lark({ appId: 'cli_bot', identities: { bot: { status: 'missing' } } }))
    await refuses('feishuBotNotReady', { app: 'cli_bot', status: 'missing' })
    writeNodeCli(join(dir, 'bin', 'lark-cli'), lark({ appId: 'cli_bot', identities: { bot: { status: 'ready' } } }, 'off'))
    await refuses('feishuUserIdentity', { mode: 'off' })
    writeNodeCli(join(dir, 'bin', 'lark-cli'), lark({ appId: 'cli_bot', identities: { bot: { status: 'ready' } } }, 'bot', { code: 0, data: {} }))
    await refuses('feishuNoBot')
    writeNodeCli(join(dir, 'bin', 'lark-cli'), 'process.stderr.write("not configured\\n"); process.exit(1)')
    await refuses('feishuCliFailed', { output: expect.stringContaining('not configured') })
  })
})
