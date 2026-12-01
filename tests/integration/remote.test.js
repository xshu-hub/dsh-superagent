import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { contribution } from '../../src/remote/client.js'
import { TYPERT } from '../../src/remote/host.js'
import { requireBrowser } from '../../src/host/workbench.js'

// This test runs installed DSH server/client transports without a webserver,
// real profile, actual browser credentials, or external model providers.
const anchor = process.env.DSH_INSTALL_DIR

test('DSH strict Remote rejects an API owner; browser calls survive the real Connection envelope', { skip: !anchor && 'DSH_INSTALL_DIR is missing' }, async t => {
  const requireDsh = createRequire(join(anchor, 'package.json'))
  const load = name => import(pathToFileURL(requireDsh.resolve(`@deepseek-ai/${name}`)).href)
  const root = await mkdtemp(join(tmpdir(), 'sa-remote-'))
  const { Context } = await load('cordis')
  const Registry = await load('dsh-typert-registry')
  const Loader = await load('dsh-typert-loader')
  const Access = await load('dsh-api-remote-access')
  const Gateway = await load('dsh-api-gateway')
  const GatewayClient = await load('dsh-api-gateway/client')
  const Connection = await load('dsh-client-connection')
  const ConnectionClient = await load('dsh-client-connection/client')
  const Credentials = await load('dsh-credentials-local')
  const host = new Context()
  const client = new Context()
  const fibers = []
  t.after(async () => {
    try { for (const fiber of fibers.reverse()) if (fiber.uid !== null) await fiber.dispose() }
    finally { await rm(root, { recursive: true, force: true }) }
  })
  async function mount(ctx, plugin, config) {
    const fiber = ctx.plugin(plugin, config)
    fibers.push(fiber)
    await fiber.await()
    return fiber
  }
  let reads = 0
  class Fixture extends TypertRemoteService {
    static inject = ['connection']
    constructor(ctx) { super(ctx, 'superAgent') }
    list() { requireBrowser(this.ctx.connection, this.ctx.invocation); reads++; return [] }
  }

  await mount(host, Registry.default ?? Registry)
  await mount(host, Access.default ?? Access)
  await mount(host, Credentials.default ?? Credentials, { path: join(root, 'creds.yaml'), watch: false })
  await mount(host, Connection.default ?? Connection)
  await mount(host, Gateway.default ?? Gateway)
  await mount(host, Fixture)
  const definitions = Loader.validateTypertManifest('@local/dsh-superagent', TYPERT)
  const reg = await mount(host, { inject: ['typert'], apply(ctx) { ctx.typert.register(definitions) } })
  const api = host.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
  let peer = host.connection.browserPeer
  const carrier = host.connection.createSharedFetchHandler('/api')
  await mount(client, Registry.default ?? Registry)
  await mount(client, ctx => ConnectionClient.installConnection(ctx, { interactions: 'none', transport: {
    fetch: (url, options) => carrier.fetch(new Request(new URL(url, 'http://probe.invalid'), options), peer),
    openStream: () => { throw new Error('No stream under test') },
  } }))
  await mount(client, GatewayClient.default ?? GatewayClient)
  await mount(client, { inject: ['remote'], async apply(ctx) { await ctx.remote.$mount(contribution) } })

  const remote = client.remote.superAgent
  assert.deepEqual(await remote.list(), { ok: true, value: [] })
  for (const method of ['create', 'input', 'answer', 'review', 'stop', 'retry', 'workspaces']) assert.equal(typeof remote[method], 'undefined')
  peer = api
  assert.equal((await remote.list()).error?.code, 'super-agent/browser-only')
  assert.equal(reads, 1)
  peer = host.connection.browserPeer
  await reg.dispose()
  assert.equal((await remote.list()).error?.code, 'gateway/definition-unavailable')
  assert.equal(reads, 1)
})
