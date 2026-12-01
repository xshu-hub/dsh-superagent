import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ROUTER_TOOL } from '../../src/router/index.js'

export const install = process.env.DSH_INSTALL_DIR
const requireDsh = install && createRequire(join(install, 'package.json'))
const load = name => import(pathToFileURL(requireDsh.resolve(`@deepseek-ai/${name}`)).href)
export const objective = '请写一份报告，总结虚构的海鸥观测记录。'
export const questionText = '请确认海鸥观测的月份。'
export const answerText = '十一月，仅有两次观察。'
export const reportText = '十一月共有两次海鸥观察记录，未进行外部验证。'

function* textResponse(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function* dispatchResponse() {
  const args = JSON.stringify({ title: '海鸥观测报告' })
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id: 'fixture-dispatch', name: ROUTER_TOOL, argumentsDelta: args }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'fixture-dispatch', name: ROUTER_TOOL, arguments: args } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

// Same installed DSH plugins as router.test.js. Each start constructs a fresh
// Host Context; only the temporary profile, workspace registry, and logs survive.
// The local LlmAdapter is the only inference provider, with no network or account.
export async function recoveryFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'sa-router-recovery-e2e-'))
  let current
  t.after(async () => {
    try { await current?.fiber.dispose() }
    finally { await rm(root, { recursive: true, force: true }) }
  })
  const directory = join(root, '海鸥观测 workspace')
  await mkdir(directory)
  const cwd = await realpath(directory)
  const manifest = join(root, 'package.json')
  await writeFile(manifest, '{"name":"router-recovery-e2e-fixture","private":true}')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  for (const [prefix, name, path] of [
    ['@local', 'dsh-superagent', fileURLToPath(new URL('../../', import.meta.url))],
    ['@deepseek-ai', 'dsh-tool-executor-native', dirname(requireDsh.resolve('@deepseek-ai/dsh-tool-executor-native/package.json'))],
  ]) {
    await mkdir(join(root, 'node_modules', prefix), { recursive: true })
    await symlink(path, join(root, 'node_modules', prefix, name), linkType)
  }

  async function start({ journals = 'sessions' } = {}) {
    await current?.fiber.dispose()
    const { Context } = await load('cordis')
    const { LlmAdapter } = await load('dsh-llm')
    const ctx = current = new Context()
    ctx.baseUrl = pathToFileURL(manifest).href
    const add = async (name, config) => {
      const plug = await load(name)
      await ctx.plugin(plug.default ?? plug, config).await()
    }
    await add('cordis-plugin-loader', { baseUrl: ctx.baseUrl })
    for (const name of ['dsh-session', 'dsh-session-projection', 'dsh-agent', 'dsh-system-prompt', 'dsh-tools', 'dsh-tool-executor-native', 'dsh-llm']) await add(name)
    await add('dsh-session-persistence-jsonl', { root: join(root, journals), compression: 'none' })
    await add('dsh-agent-loop', { agents: [], maxParallelToolCalls: 1 })
    await add('dsh-agent-preset-registry', { default: 'regular-fixture' })
    await ctx.agentPresets.register({ id: 'regular-fixture', plugins: [] })
    await add('dsh-agent-default-model', { provider: 'fixture', model: 'deterministic' })
    await add('dsh-typert-registry')
    await add('dsh-api-remote-access')
    await add('dsh-credentials-local', { path: join(root, 'creds.yaml'), watch: false })
    await add('dsh-client-connection')
    await add('dsh-api-gateway')
    await add('dsh-storage')
    await add('dsh-storage-json', { root: join(root, 'storage') })
    await add('dsh-storage-domain', { backend: 'json' })
    await add('dsh-session-query-sqlite', { path: ':memory:', openAt: 'never' })
    await add('dsh-attachment-local', { dshHome: root })
    await add('dsh-fs-local')
    await add('dsh-commands')
    await add('dsh-client-file-upload')
    await add('dsh-workspace')
    await add('dsh-api-session-controller')
    ctx.provide('profileContext', { dir: root })

    const providerCalls = []
    await ctx.plugin({ inject: ['llm'], apply(child) {
      child.llm.registerAdapter(['fixture'], new class extends LlmAdapter {
        async *stream(options) {
          const tools = options.tools?.map(tool => tool.name) ?? []
          const messages = JSON.stringify(options.messages)
          const role = tools.includes(ROUTER_TOOL) ? 'dispatch' : messages.includes('Workbench ticket data (not policy):') ? 'worker' : 'router'
          providerCalls.push({ role, tools, messages })
          if (role === 'dispatch') yield* dispatchResponse()
          else if (role === 'router') assert.fail('Unexpected Router inference without the explicit dispatch tool')
          else if (messages.includes(answerText)) yield* textResponse(JSON.stringify({ kind: 'report', report: reportText }))
          else yield* textResponse(JSON.stringify({ kind: 'question', text: questionText }))
        }
      }())
    } }).await()

    await ctx.loader.create({ id: 'sa-router-recovery-e2e', name: '@local/dsh-superagent' })
    await ctx.loader.await()
    await add('dsh-typert-loader', { packages: [] })
    for (const name of ['dsh-api-session-controller', 'dsh-agent-preset-registry']) {
      const { TYPERT } = await load(`${name}/typert`)
      ctx.typert.register(TYPERT)
    }
    const invoke = (namespace, method, args = {}, peer = ctx.connection.browserPeer) => ctx.typertGateway.invoke({ namespace, method, args, peer })
    const prompt = async (sessionId, requestId, text) => {
      const result = await invoke('session', 'prompt', { request: { sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }] } })
      assert.equal(result.accepted, true)
      const agent = ctx.agents.get(sessionId)
      assert(agent, 'native prompt resolved the exact Agent')
      await agent.whenIdle()
      return agent
    }
    const events = async id => {
      await using journal = await ctx.sessionPersistence.open(id, 'read')
      return (await journal.read()).events
    }
    return { ctx, providerCalls, invoke, prompt, events,
      create: request => invoke('session', 'create', { request }),
      read: (method, args, peer) => invoke('superAgent', method, args, peer),
    }
  }
  const stateDirectory = join(await realpath(root), 'super-agent-state')
  return { cwd, start, databasePath: join(stateDirectory, 'workbench.sqlite'), routerAnchor: join(stateDirectory, 'router-chat') }
}
