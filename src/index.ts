/** Main plugin entry: mounts the Runtime and provides its restart callback for deployment account changes. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Runtime, STATE_LOCK_STALE_MS } from './app/runtime.ts'
import { Config, machineOf, type DeploymentConfig } from './deployment.ts'

export const name = 'dsh-superagent'
export const inject = ['agents', 'sessionController', 'sessionPersistence', 'sessionProjections', 'workingDirectory', 'workspaceRegistry', 'permissionPresets', 'tools', 'systemPrompt', 'skills', 'webServer', 'llm', 'subprocess']
export { Config }
export async function apply(ctx: Context, config: DeploymentConfig): Promise<void> {
  const profileDir = (ctx.get('profileContext') as { dir?: string } | undefined)?.dir
  const machine = machineOf(config, profileDir ? join(profileDir, 'dsh-superagent-state') : undefined)
  // The management panel provides its own settings UI, so disable DSH's auto-generated settings page.
  ctx.inject(['settings'], child => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  // Volatile limits update in place without a restart; account changes restart dsh-superagent. DSH's settings service stops
  // serving this entry while dsh-superagent restarts and rereads it only on a configuration write, so trigger `describe()`
  // after restart to keep open configuration forms editable without a page reload.
  // TODO: drop the read once DSH's settings service rereads an entry whose plugin becomes active again.
  const restart = (): void => {
    ctx.fiber.restart().then(() => { ctx.get('settings')?.describe() }).catch((error: unknown) => { ctx.logger.error('dsh-superagent restart failed: %s', String(error)) })
  }
  const startup = new AbortController()
  ctx.effect(() => () => startup.abort())
  // The previous process can leave a fresh lock after a crash. Let the owner heartbeat expire before failing startup.
  const deadline = Date.now() + STATE_LOCK_STALE_MS + 2000
  let runtime: Runtime
  for (;;) {
    startup.signal.throwIfAborted()
    try { runtime = new Runtime(ctx, machine, restart); break }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ELOCKED' || Date.now() >= deadline) throw error
      await delay(1000, undefined, { signal: startup.signal })
    }
  }
  ctx.effect(() => async () => { await runtime.stop() })
  await runtime.ready
  ctx.logger.info(runtime.configured() ? 'dsh-superagent ready; the Superagent sidebar entry opens the management panel' : `dsh-superagent is waiting for setup: ${runtime.setupProblem?.detail ?? ''}`)
}
export type { Deployment, DeploymentConfig } from './deployment.ts'
export * from './core/index.ts'
