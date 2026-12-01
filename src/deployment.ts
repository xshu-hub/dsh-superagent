/** Plugin configuration and startup verification for deployment state. */
import { LIMITS } from './limits.ts'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Volatile } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { runAsWorker, sameDirectory, withoutDirectory, workerBin } from './infra/environment.ts'

export const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\])/
const absolute = (description: string) => s.string().pattern(ABSOLUTE_PATH).description(`${description} Absolute path.`)
/** Plugin configuration of the dsh-superagent entry. Volatile fields apply without a restart because dsh-superagent reads them on each use; changing `stateDir` remounts the plugin. */
export const Config = s.object({
  localMemoryOwner: s.string().description('Single-user web profile owner for shared memory when local DSH web RPC messages omit a principal. Leave unset on shared profiles.'),
  stateDir: absolute('Directory for the database, locks, worker shims, the agent\'s git configuration and, by default, the ticket directories. Defaults to <profileDir>/dsh-superagent-state when omitted.'),
  promptMaxChars: s.number().min(LIMITS.promptMaxChars.min).max(LIMITS.promptMaxChars.max).step(1).default(100000)
    .description('Largest saved prompt configuration, in characters.').volatile(),
  admissionContextMaxPages: s.number().min(LIMITS.admissionContextMaxPages.min).max(LIMITS.admissionContextMaxPages.max).step(1).default(10)
    .description('Pages of thread context one assessment may read.').volatile(),
  admissionContextTimeoutMs: s.number().min(LIMITS.admissionContextTimeoutMs.min).max(LIMITS.admissionContextTimeoutMs.max).step(1)
    .default(15000).description('Time limit of one context read during an assessment, in milliseconds.').volatile(),
})
export type DeploymentConfig = ReturnType<typeof Config>
export interface Machine {
  localMemoryOwner?: string
  stateDir: string
  promptMaxChars: Volatile<number>
  admissionContextMaxPages: Volatile<number>
  admissionContextTimeoutMs: Volatile<number>
}
export type Deployment = Machine

/** Read machine settings and reject unknown configuration keys. */
export function machineOf(config: DeploymentConfig, fallbackStateDir?: string): Machine {
  const unknown = Object.keys(config).filter(key => !(key in (Config.dict ?? {})))
  if (unknown.length) throw new Error(`dsh-superagent configuration has keys it does not use: ${unknown.join(', ')}; docs/006-deployment.md lists the keys`)
  const { promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs } = config
  const stateDir = config.stateDir || fallbackStateDir
  if (!stateDir || (!isAbsolute(stateDir) && !ABSOLUTE_PATH.test(stateDir))) throw new Error('stateDir must be an absolute path')
  return { stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs,
    ...(config.localMemoryOwner?.trim() ? { localMemoryOwner: config.localMemoryOwner.trim() } : {}) }
}

/** Resolve a command name or absolute path to an executable file, ignoring the worker shim directory. */
export function executable(name: string, path: string, exclude?: string): string {
  const hasSep = name.includes('/') || (process.platform === 'win32' && name.includes('\\'))
  if (hasSep && !isAbsolute(name)) throw new Error(`${name} must be a command name or an absolute path`)
  const dirs = path.split(delimiter).filter(dir => isAbsolute(dir) && !(exclude && sameDirectory(dir, exclude)))
  const bases = isAbsolute(name) ? [name] : dirs.map(dir => join(dir, name))
  const exts = process.platform === 'win32'
    ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => ext.toLowerCase())]
    : ['']
  for (const base of bases) {
    for (const ext of exts) {
      const candidate = ext && !base.toLowerCase().endsWith(ext.toLowerCase()) ? `${base}${ext}` : base
      try { if (statSync(candidate).isFile()) { accessSync(candidate, constants.X_OK); return candidate } }
      catch { /* Not an executable file here; try the next candidate. */ }
    }
  }
  throw new Error(`${name} is not an executable file${isAbsolute(name) ? '' : ' on PATH'}`)
}

export type Probe = (argv: string[], env?: Record<string, string>) => Promise<string>
/** Run startup checks through DSH's worker subprocess service with worker shims removed from PATH so wrapper scripts reach the real binary. */
export function workerProbe(subprocess: SubprocessRuntime, stateDir: string, cwd: string, signal: AbortSignal): Probe {
  const path = withoutDirectory(process.env.PATH ?? '', workerBin(stateDir))
  return (argv, env) => runAsWorker(subprocess, argv, cwd, AbortSignal.any([signal, AbortSignal.timeout(60_000)]), { PATH: path, ...env })
}

/** Resolve the base deployment from machine configuration. */
export async function resolveDeployment(machine: Machine): Promise<Deployment> {
  return { ...machine }
}
