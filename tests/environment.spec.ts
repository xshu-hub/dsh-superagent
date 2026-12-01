import { execFile, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SENSITIVE_ENV_PATTERN, type SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { GIT_LOCATION, agentVariables, runAsWorker, verifyDirectory, verifyEnvironment, withoutDirectory, workerBin, workerGitConfig, writeEnvironment }
  from '../src/infra/environment.ts'
import { CliError } from '../src/infra/commands.ts'
import { testDeployment } from './fixtures/deployment.ts'
import { gitEnv } from './fixtures/git.ts'

// Git and shell subprocesses can exceed the 5s default timeout when the test suite runs in parallel.
vi.setConfig({ testTimeout: 30_000 })
const exec = promisify(execFile)
const win32 = process.platform === 'win32'
const shimName = (name: string) => win32 ? `${name}.cmd` : name
let dir: string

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

function runShim(file: string, args: string[], extraEnv?: Record<string, string | undefined>) {
  const [program, argv] = win32 ? ['cmd.exe', ['/d', '/c', file, ...args]] : [file, args]
  return exec(program, argv, { env: { ...process.env, ...extraEnv }, timeout: 10_000 })
}

/** Worker shell environment after DSH strips credential-shaped variables. */
const workerEnv = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !SENSITIVE_ENV_PATTERN.test(entry[0])))

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'environment-')); mkdirSync(join(dir, 'real')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('worker shims', () => {
  it('run a lark-cli wrapper without reaching the shim again, and keep the caller\'s other PATH entries', async () => {
    const wrapper = writeNodeCli(join(dir, 'lark-agent'), 'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), path: process.env.PATH }))')
    await writeEnvironment(testDeployment({ stateDir: dir, feishu: { ...testDeployment().feishu!, cli: wrapper } }), [])
    const bin = workerBin(dir)
    const rest = [join(dir, 'venv'), join(dir, 'real'), process.env.PATH ?? ''].join(delimiter)
    const { stdout } = await runShim(join(bin, shimName('lark-cli')), ['im', '+chat-list'], { PATH: [bin, rest].join(delimiter) })
    const parsed = JSON.parse(stdout) as { args: string[]; path: string }
    expect(parsed.args).toEqual(['im', '+chat-list'])
    expect(parsed.path.split(delimiter).map(p => p.toLowerCase())).not.toContain(bin.toLowerCase())
    expect(parsed.path).toContain(join(dir, 'venv'))
  })
  it('make `lark-cli` fail without a Feishu bot and each blocked command fail cleanly', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir, feishu: undefined }), ['blocked-tool'])
    const bin = workerBin(dir)
    const larkResult = await runShim(join(bin, shimName('lark-cli')), ['im', '+chat-list']).catch(e => e)
    expect(larkResult).toMatchObject({ code: 1 })
    expect(String(larkResult.stderr).trim()).toBe('lark-cli is unavailable: this installation has no Feishu bot.')
    const blockedResult = await runShim(join(bin, shimName('blocked-tool')), []).catch(e => e)
    expect(blockedResult).toMatchObject({ code: 1 })
    expect(String(blockedResult.stderr).trim()).toBe('blocked-tool is blocked in this installation.')
  })
  it('keep `lark-cli` working, and shim no `git`, when the blocked commands name the commands workers need', async () => {
    const lark = writeNodeCli(join(dir, 'lark-bot'), 'process.stdout.write("lark " + process.argv.slice(2).join(" ") + "\\n")')
    const base = testDeployment()
    await writeEnvironment(testDeployment({ stateDir: dir, feishu: { ...base.feishu!, cli: lark } }), ['git', 'lark-cli'])
    const bin = workerBin(dir)
    const { stdout } = await runShim(join(bin, shimName('lark-cli')), ['im'])
    expect(stdout.trim()).toBe('lark im')
    expect(readdirSync(bin)).not.toContain(shimName('git'))
  })
  it('replace only what dsh-superagent wrote and refuse anything else in its places', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir }), ['old-cli'])
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    expect(readdirSync(workerBin(dir)).sort()).toEqual([shimName('lark-cli')])
    const markerLine = readFileSync(join(workerBin(dir), shimName('lark-cli')), 'utf8').split(/\r?\n/)[1]!
    // A file that merely contains the marker on a later line, a directory, and a foreign gitconfig are all rejected.
    writeFileSync(join(workerBin(dir), 'notes'), `notes\nmore\n${markerLine}\n`)
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(`${join(workerBin(dir), 'notes')} was not written by dsh-superagent`)
    rmSync(join(workerBin(dir), 'notes'))
    mkdirSync(join(workerBin(dir), 'subdir'))
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow('subdir was not written by dsh-superagent')
    rmSync(join(workerBin(dir), 'subdir'), { recursive: true })
    writeFileSync(workerGitConfig(dir), '[user]\n\tname = someone\n')
    await expect(writeEnvironment(testDeployment({ stateDir: dir }), [])).rejects.toThrow(`${workerGitConfig(dir)} was not written by dsh-superagent`)
    expect(readFileSync(workerGitConfig(dir), 'utf8')).toBe('[user]\n\tname = someone\n')
  })
  it('replaces the files it wrote under the project\'s earlier names', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir }), ['old-cli', 'older-cli'])
    const legacy = (file: string, name: string) => writeFileSync(file, readFileSync(file, 'utf8').replace(/^(rem |# )Written by dsh-superagent/m, `# Written by ${name}`))
    legacy(join(workerBin(dir), shimName('old-cli')), 'dsh-tag')
    legacy(join(workerBin(dir), shimName('older-cli')), 'dsh-freelancer')
    legacy(workerGitConfig(dir), 'dsh-go')
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    expect(readdirSync(workerBin(dir)).sort()).toEqual([shimName('lark-cli')])
    expect(readFileSync(workerGitConfig(dir), 'utf8')).toContain('Written by dsh-superagent')
  })
})

describe('agent git configuration', () => {
  it('ignores the operator\'s global and system git configuration, also after DSH drops credential-shaped variables', async () => {
    const home = join(dir, 'home'); mkdirSync(home)
    writeFileSync(join(home, '.gitconfig'), '[commit]\n\tgpgsign = true\n[credential]\n\thelper = osxkeychain\n')
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    // Operator identity variables and git's fallback from the OS username must not apply to worker commits.
    const env = workerEnv({ PATH: process.env.PATH, HOME: home, USERPROFILE: home, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.abbrev', GIT_CONFIG_VALUE_0: '12', GIT_AUTHOR_NAME: 'Operator', GIT_COMMITTER_EMAIL: 'operator@example.com', ...agentVariables(dir) })
    const git = async (...args: string[]): Promise<string> => (await exec('git', args, { cwd: dir, env })).stdout.trim()
    await git('init', '-q', 'repo')
    expect(await git('config', '--get-all', 'credential.helper')).toBe('')
    expect(await git('config', '--get', 'user.useConfigOnly')).toBe('true')
    await expect(git('config', 'commit.gpgsign')).rejects.toThrow()
    await expect(git('config', 'core.abbrev')).rejects.toThrow()
    expect(env).not.toHaveProperty('GIT_AUTHOR_NAME')
    expect(env).not.toHaveProperty('GIT_COMMITTER_EMAIL')
    await expect(git('-C', 'repo', 'commit', '--allow-empty', '-q', '-m', 'without identity')).rejects.toMatchObject({ stderr: expect.stringContaining('no email was given') })
    await git('-C', 'repo', '-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', 'commit', '--allow-empty', '-q', '-m', 'with identity')
    expect(await git('-C', 'repo', 'log', '-1', '--format=%an <%ae> / %cn <%ce>')).toBe('Alice <alice@example.com> / Alice <alice@example.com>')
  })
})

it('fails instead of asking the operator\'s askpass helpers when credentials are requested', async () => {
  const log = join(dir, 'asked')
  const askpass = writeNodeCli(join(dir, 'askpass'), `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(log)}, 'asked\\n'); console.log('operator-secret')`)
  await writeEnvironment(testDeployment({ stateDir: dir }), [])
  const env = workerEnv({ PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, GIT_ASKPASS: askpass, SSH_ASKPASS: askpass, ...agentVariables(dir) })
  await exec('git', ['init', '-q', 'repo'], { cwd: dir, env })
  await exec('git', ['-C', 'repo', 'config', 'core.askPass', askpass], { cwd: dir, env })
  const fill = exec('git', ['-C', 'repo', 'credential', 'fill'], { cwd: dir, env, timeout: 10_000 })
  fill.child.stdin?.end('protocol=https\nhost=example.com\n\n')
  await expect(fill).rejects.toMatchObject({ stderr: expect.stringContaining('terminal prompts disabled') })
  expect(() => readFileSync(log, 'utf8')).toThrow()
})

it('removes every spelling of a directory from PATH and keeps the other entries', () => {
  mkdirSync(join(dir, 'state', 'worker-bin'), { recursive: true })
  symlinkSync(join(dir, 'state'), join(dir, 'link'), win32 ? 'junction' : 'dir')
  const bin = join(dir, 'state', 'worker-bin')
  const sep = win32 ? '\\' : '/'
  expect(withoutDirectory([`${bin}${sep}`, join(dir, 'link', 'worker-bin'), '/usr/bin', 'node_modules/.bin'].join(delimiter), bin))
    .toBe(['/usr/bin', 'node_modules/.bin'].join(delimiter))
})

/** Minimal SubprocessRuntime backed by child_process.spawn with an isolated global git config. */
const subprocess = (config: string): SubprocessRuntime => ({
  spawn: ({ argv, cwd }: { argv: readonly string[]; cwd: string }) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env: gitEnv({ GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' }) })
    const output = { stdout: '', stderr: '' }
    child.stdout.on('data', chunk => { output.stdout += String(chunk) })
    child.stderr.on('data', chunk => { output.stderr += String(chunk) })
    const reader = (name: 'stdout' | 'stderr') => ({ readFrom: () => ({ text: output[name], nextOffset: 0, lossy: false }) })
    const done = new Promise(resolve => child.on('close', code => resolve({ exitCode: code, signal: null })))
    return { done, collected: { stdout: reader('stdout'), stderr: reader('stderr') } }
  },
}) as unknown as SubprocessRuntime

describe('ticket directory check', () => {
  const signal = new AbortController().signal
  const env = () => gitEnv({ GIT_CONFIG_GLOBAL: join(dir, 'global'), GIT_CONFIG_NOSYSTEM: '1' })
  const git = (...args: string[]) => exec('git', args, { cwd: dir, env: env() })
  const check = (directory: string) => verifyDirectory(join(dir, directory), subprocess(join(dir, 'global')), signal)
  beforeEach(() => { writeFileSync(join(dir, 'global'), '[credential]\n\thelper = global-helper\n') })
  it('verifies worker git configuration resolves user.useConfigOnly from workerGitConfig', async () => {
    await writeEnvironment(testDeployment({ stateDir: dir }), [])
    await expect(verifyEnvironment({ stateDir: dir }, subprocess(workerGitConfig(dir)), signal)).resolves.toBeUndefined()
  })
  it('passes a directory whose repository adds no credentials, and one outside any repository', async () => {
    await git('init', '-q', 'repo')
    await expect(check('repo')).resolves.toBeUndefined()
    // When no config key matches at all, git config --get-regexp exits with status 1.
    writeFileSync(join(dir, 'global'), '')
    await expect(check('real')).resolves.toBeUndefined()
  })
  it('names the credential settings of the repository\'s own configuration', async () => {
    await git('init', '-q', 'repo')
    await git('-C', 'repo', 'config', 'http.https://example.com/.extraheader', 'AUTHORIZATION: basic x')
    await expect(check('repo')).rejects.toThrow('sets http.https://example.com/.extraheader')
  })
  it('fails when git cannot read the repository\'s configuration, instead of passing it', async () => {
    await git('init', '-q', 'repo')
    writeFileSync(join(dir, 'repo', '.git', 'config'), '[core\n')
    await expect(check('repo')).rejects.toThrow(/bad config/)
  })
  it('reports a failed command\'s exit status', async () => {
    const failing = [process.execPath, '-e', 'process.stderr.write("nope\\n"); process.exit(3)']
    const error = await runAsWorker(subprocess(join(dir, 'global')), failing, dir, signal).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CliError)
    expect(error).toMatchObject({ message: 'nope', exitCode: 3 })
  })
})

describe('the repository the host\'s environment names', () => {
  it('is left alone by the tests\' git and named in no worker\'s environment, as when they run inside `git rebase --exec`', async () => {
    // A scratch repository stands for the one under test, which `git rebase --exec` names in GIT_DIR and GIT_WORK_TREE.
    await exec('git', ['init', '-q', 'scratch'], { cwd: dir, env: gitEnv() })
    const config = () => readFileSync(join(dir, 'scratch', '.git', 'config'), 'utf8')
    const before = config()
    vi.stubEnv('GIT_DIR', join(dir, 'scratch', '.git')); vi.stubEnv('GIT_WORK_TREE', join(dir, 'scratch'))
    // The operator's limit on git's search for a repository names none, and stays.
    vi.stubEnv('GIT_CEILING_DIRECTORIES', dir)
    try {
      // What the tests do: a repository of their own, checked as a ticket directory.
      await exec('git', ['init', '-q', 'repo'], { cwd: dir, env: gitEnv({ GIT_CONFIG_GLOBAL: join(dir, 'global'), GIT_CONFIG_NOSYSTEM: '1' }) })
      writeFileSync(join(dir, 'global'), '')
      await expect(verifyDirectory(join(dir, 'repo'), subprocess(join(dir, 'global')), new AbortController().signal)).resolves.toBeUndefined()
      expect(readdirSync(join(dir, 'repo'))).toContain('.git')
      expect(config()).toBe(before)
      // The worker environment, which workers' shells and the host's own commands get, names no repository.
      const env = workerEnv({ ...process.env, ...agentVariables(dir) })
      for (const name of GIT_LOCATION) expect(env, name).not.toHaveProperty(name)
      expect(env.GIT_CEILING_DIRECTORIES).toBe(dir)
    } finally { vi.unstubAllEnvs() }
  })
})
