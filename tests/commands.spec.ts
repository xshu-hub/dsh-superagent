import { basename } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CliError, Commands, commandError } from '../src/infra/commands.ts'
import { testDeployment } from './fixtures/deployment.ts'

const deployment = testDeployment()

describe('environment-isolated command execution', () => {
  it('runs every command with its environment over the process environment, where undefined removes a variable', async () => {
    process.env.TEST_AMBIENT_VAR = 'personal'
    try {
      const output = await new Commands(() => deployment, { TEST_AMBIENT_VAR: undefined, DSH_SUPERAGENT_PROBE: 'agent' }, new AbortController().signal)
        .run(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({ probe: process.env.DSH_SUPERAGENT_PROBE, ambient: process.env.TEST_AMBIENT_VAR }))'])
      expect(JSON.parse(output)).toEqual({ probe: 'agent' })
    } finally { delete process.env.TEST_AMBIENT_VAR }
  })
})

it('names only the program and how it ended when a command prints no diagnostics, never its arguments', async () => {
  const commands = new Commands(() => deployment, {}, new AbortController().signal)
  const secret = 'secret reply text'
  const nodeName = basename(process.execPath)
  await expect(commands.run(process.execPath, ['-e', 'process.exit(3)', secret])).rejects.toMatchObject({ message: `${nodeName} exited with code 3`, exitCode: 3 })
  expect(commandError({ killed: false, signal: 'SIGKILL', code: null, stderr: '' }, '/path/worker-tool')).toMatchObject({ message: 'worker-tool was stopped by SIGKILL' })
  await expect(commands.run('/no/such/program', [secret])).rejects.toMatchObject({ message: 'program could not run: ENOENT' })
  // Timeouts kill the child with SIGTERM; Node's default error message would echo every argument.
  const timedOut = { killed: true, signal: 'SIGTERM', code: null, stderr: '',
    message: 'Command failed: /path/git-helper fetch --secret-arg' }
  expect(commandError(timedOut, '/path/git-helper')).toMatchObject({ message: 'git-helper timed out after 90 s' })
  expect(String(commandError(timedOut, '/path/git-helper'))).not.toContain('secret-arg')
})

it('reports failures as CliError with the code the CLI names and the exit status, while preserving AbortError', async () => {
  const notFound = commandError({ stderr: 'cli: Not Found (HTTP 404)\n', code: 1 })
  expect(notFound).toBeInstanceOf(CliError)
  expect(notFound).toMatchObject({ message: 'cli: Not Found (HTTP 404)', code: 404, exitCode: 1 })
  expect(commandError({ stderr: JSON.stringify({ error: { code: 999, message: 'scope missing' } }),
    code: 1 })).toMatchObject({ message: 'scope missing (999)', code: 999 })
  const aborted = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', stderr: '' })
  expect(commandError(aborted)).toBe(aborted)
  const controller = new AbortController()
  const running = new Commands(() => deployment, {}, controller.signal).run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'])
  controller.abort()
  await expect(running).rejects.toMatchObject({ name: 'AbortError' })
})

it('stops a running command when the signal of its work aborts, or the lifetime, and leaves the other work running', async () => {
  const lifetime = new AbortController(), work = new AbortController()
  const commands = new Commands(() => deployment, {}, lifetime.signal)
  const started = Date.now()
  const running = commands.withSignal(work.signal).run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'])
  work.abort()
  await expect(running).rejects.toThrow()
  expect(await commands.run(process.execPath, ['-e', 'process.stdout.write("still\\n")'])).toBe('still\n')
  const other = commands.withSignal(new AbortController().signal).run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'])
  lifetime.abort()
  await expect(other).rejects.toThrow()
  expect(Date.now() - started).toBeLessThan(4000)
})
