import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SettingsSchema } from '../src/policy.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import type { SourceKind } from '../src/sources/kind.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { key, type ChannelRef, type OutboundMessage, type Trigger } from '../src/core/index.ts'
import { Commands } from '../src/infra/commands.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { sourceContextOf, type SourceContextDeps } from '../src/app/source-context.ts'
import { testDeployment } from './fixtures/deployment.ts'

type ChatConfig = {
  chats: { chatId: string; listen: 'mentions' | 'all' }[]
  directMessages: boolean
}

const chatTriggerId = (messageId: string) => key('chat', messageId)
const chatChannel = (chatId: string, messageId: string, direct: boolean): ChannelRef => ({
  source: 'chat',
  thread: `chat:${chatId}:${messageId}`,
  address: { chatId, messageId, ...(direct ? { direct: 'true' } : {}) },
})
const chatTrigger = (input: { messageId: string; chatId: string; direct?: boolean; senderId: string; text: string; parentId?: string }): Trigger => ({
  id: chatTriggerId(input.messageId),
  source: 'chat',
  threads: [{ source: 'chat', id: `${input.chatId}:${input.messageId}` }],
  actor: { source: 'chat', id: input.senderId },
  human: true,
  at: '2026-09-09T00:00:00.000Z',
  text: input.text,
  channel: chatChannel(input.chatId, input.messageId, !!input.direct),
  meta: { chatId: input.chatId, messageId: input.messageId, direct: !!input.direct, ...(input.parentId ? { parentId: input.parentId } : {}) },
})

const chatKind: SourceKind<ChatConfig> = {
  kind: 'chat',
  title: { zh: '群聊', en: 'Chat' },
  description: { zh: '', en: '' },
  health: ['chat'],
  schema: z.object({
    chats: z.array(z.object({ chatId: z.string(), listen: z.enum(['mentions', 'all']) })).default([]),
    directMessages: z.boolean().default(true),
  }).strict(),
  fields: [],
  repliesTo: trigger => typeof trigger.meta.parentId === 'string' ? chatTriggerId(trigger.meta.parentId) : undefined,
  find: query => ({
    threads: [],
    terms: [...new Set([...query.matchAll(/\bom_[a-z0-9_]+\b/g)].map(match => match[0]))],
  }),
  channel: {
    allowed: (address, config) => address.direct === 'true'
      ? config.directMessages
      : config.chats.some(item => item.chatId === address.chatId),
    send: async ({ commands }, message) => {
      await commands.run('git', ['reply', message.channel.address.messageId ?? '', message.text])
      return 'sent'
    },
    link: address => ({ url: `https://chat.example/${address.chatId ?? ''}`, label: { zh: '群聊消息', en: 'Chat message' } }),
  },
  policy: {
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().regex(/^ou_/), name: z.string().optional() }).strict()).default([]),
      syncChat: z.string().default(''),
    }).strict(),
    fields: [],
    explicit: { zh: '提及', en: 'mention' },
    unnamed: { person: { zh: '群聊用户', en: 'Chat user' }, bot: { zh: '群聊机器人', en: 'Chat bot' } },
  },
}

const probe: SourceKind<{ interval: number }> = {
  kind: 'probe', title: { zh: '探针', en: 'Probe' }, description: { zh: '', en: '' }, health: [],
  schema: z.object({ interval: z.number().int().min(1).default(5) }).strict(),
  fields: [{ key: 'interval', type: 'number', min: 1, max: 60, label: { zh: '间隔', en: 'Interval' } }],
}

const alpha: SourceKind<{ topic: string }> = {
  kind: 'alpha', title: { zh: 'Alpha', en: 'Alpha' }, description: { zh: '', en: '' }, health: ['alpha'],
  schema: z.object({ topic: z.string().default('general') }).strict(),
  fields: [],
  find: query => query.startsWith('#') ? { threads: [`alpha:${query.slice(1)}`], terms: [] } : { threads: [], terms: [] },
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string(), name: z.string().optional() })).default([]) }),
    fields: [],
    explicit: { zh: '提及', en: 'mention' },
  },
}

describe('Source registry', () => {
  it('lists every installed kind with defaults, in id order, followed by stored instances whose kind is not installed', () => {
    const settings = SettingsSchema.parse({ sources: { probe: { enabled: false, config: { interval: 9 } }, retired: { enabled: true, config: { x: 1 } } } })
    const sources = new SourceRegistry(() => settings)
    sources.register(probe); sources.register(alpha)
    expect(sources.instances()).toEqual([
      { id: 'alpha', kind: 'alpha', enabled: true, config: { topic: 'general' }, installed: true },
      { id: 'probe', kind: 'probe', enabled: false, config: { interval: 9 }, installed: true },
      { id: 'retired', kind: 'retired', enabled: true, config: { x: 1 }, installed: false },
    ])
  })
  it('validates submitted instances with the kind schema and refuses kinds that are not installed', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(probe)
    expect(sources.validate('probe', { enabled: true, config: {} })).toEqual({ enabled: true, config: { interval: 5 } })
    expect(() => sources.validate('probe', { enabled: true, config: { interval: 0 } })).toThrow()
    expect(() => sources.validate('missing', { enabled: true, config: {} })).toThrow('not installed')
  })
  it('sends, links and reads a kind\'s Threads through its own channel and context, and nothing for a kind without them', async () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { probe: { enabled: true, config: { interval: 7 } } } }))
    const sent: OutboundMessage[] = []
    const read: unknown[] = []
    sources.register({ ...probe,
      channel: { send: async (_host, message) => { sent.push(message); return 'sent' },
        link: address => ({ url: `https://probe/${address.room}`, label: { zh: '探针', en: 'Probe' } }) },
      threadContext: { messageId: trigger => String(trigger.meta.id), read: async (_commands, trigger, part, cursor, config) => {
        read.push([trigger.id, part, cursor, config.interval])
        return { messages: [{ id: 'm1', from: 'u', at: '1', text: '' }],
          body: { page: cursor ?? 'first' } }
      } } })
    const commands = {} as Commands
    const message = (source: string): OutboundMessage => ({ id: 'r1', channel: { source, thread: 'probe:1', address: { room: 'r' } },
      text: 'hi', kind: 'reply' })
    expect(await sources.send(message('probe'), commands)).toBe('sent')
    expect(sent).toEqual([message('probe')])
    // A kind that is not installed keeps its replies waiting; links to it have no page.
    expect(await sources.send(message('retired'), commands)).toBe('waiting')
    expect(sources.link(message('probe').channel, {})).toEqual({ url: 'https://probe/r', label: { zh: '探针', en: 'Probe' } })
    expect(sources.link(message('retired').channel, {})).toEqual({ url: '', label: { zh: 'retired', en: 'retired' } })
    const trigger = { id: 't1', source: 'probe', threads: [{ source: 'probe', id: '1' }], actor: { source: 'probe', id: 'u' }, human: true,
      at: '', text: 'hi', meta: { id: 'm1' } }
    const context = sources.threadContext(trigger)!
    expect(context.messageId).toBe('m1')
    expect(await context.read(commands, 'thread', '2')).toMatchObject({ body: { page: '2' } })
    expect(read).toEqual([['t1', 'thread', '2', 7]])
    expect(context.images('img_x')).toEqual([])
    await expect(context.image({} as Agent, commands, { id: 'm1', text: '' }, 'img_x', '',
      new AbortController().signal)).rejects.toThrow('no images')
    // A kind without a channel or a context has neither.
    sources.register({ ...probe, kind: 'quiet' })
    expect(await sources.send(message('quiet'), commands)).toBe('gone')
    expect(sources.threadContext({ ...trigger, source: 'quiet' })).toBeUndefined()
  })
  it('refuses a kind that declares a health entry another kind or dsh-superagent itself reports, and gives up its entries at unregister', () => {
    const board = new HealthBoard()
    // Pre-claim built-in health entries; sync:* entries are reserved for settings sync.
    for (const name of ['runtime', 'reply']) board.claim(name)
    const sources = new SourceRegistry(() => SettingsSchema.parse({}), board)
    const unregister = sources.register(alpha)
    expect(() => sources.register({ ...probe, health: ['alpha'] })).toThrow('declares the health entry alpha')
    for (const name of ['runtime', 'reply', 'sync:alpha']) expect(() => sources.register({ ...probe, health: ['probe', name] })).toThrow(name)
    expect(sources.kind('probe')).toBeUndefined()
    sources.register({ ...probe, health: ['probe'] })
    const context = (kind: { kind: string; health: readonly string[] }) => sourceContextOf({ sources } as unknown as SourceContextDeps, kind)
    const first = context(alpha)
    first.report('alpha', { state: 'ready', detail: 'ok' })
    expect(board.all.alpha).toEqual({ state: 'ready', detail: 'ok' })
    expect(() => first.report('probe', { state: 'ready', detail: '' })).toThrow('has no health entry probe')
    // A report sent after its kind unregisters (such as from an exiting CLI listener) is ignored and does not affect a later registration.
    unregister()
    expect(() => first.report('alpha', { state: 'error', detail: 'WARN exiting' })).not.toThrow()
    expect(board.all.alpha).toBeUndefined()
    sources.register(alpha)
    first.report('alpha', { state: 'error', detail: 'late' })
    expect(board.all.alpha).toEqual({ state: 'starting', detail: '' })
    context(alpha).report('alpha', { state: 'ready', detail: 'again' })
    expect(board.all.alpha).toEqual({ state: 'ready', detail: 'again' })
  })
  it('names the Trigger whose message a Trigger\'s message answers, where its kind can', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(chatKind); sources.register(alpha)
    const reply = chatTrigger({ messageId: 'om_2', chatId: 'oc_1', senderId: 'ou_alice', text: 'yes', parentId: 'om_1' })
    expect(sources.repliesTo(reply)).toBe(chatTriggerId('om_1'))
    expect(sources.repliesTo({ ...reply, meta: { ...reply.meta, parentId: undefined } })).toBeUndefined()
    expect(sources.repliesTo({ ...reply, source: 'alpha' })).toBeUndefined()
  })
  it('finds what a search query names in each kind\'s terms', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(chatKind); sources.register(alpha)
    expect(sources.find('#12')).toEqual({ threads: ['alpha:12'], terms: [] })
    expect(sources.find('see om_abc and om_abc, om_def')).toEqual({ threads: [], terms: ['om_abc', 'om_def'] })
    expect(sources.find('login fails')).toEqual({ threads: [], terms: [] })
    expect(chatKind.policy!.unnamed).toEqual({ person: { zh: '群聊用户', en: 'Chat user' }, bot: { zh: '群聊机器人', en: 'Chat bot' } })
  })
  it('refuses a second registration of one kind and forgets a kind after its disposer runs', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    const dispose = sources.register(probe)
    expect(() => sources.register(probe)).toThrow('already registered')
    dispose()
    expect(sources.instance('probe')).toBeUndefined()
  })
  it('validates each Source\'s part of the Policy with its kind, keeping parts of kinds that are not installed as stored', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({ policy: { sources: { chat: { allowed: [{ id: 'ou_alice' }] } } } }))
    sources.register(chatKind); sources.register(alpha)
    expect(sources.validatePolicy({ chat: { allowed: [{ id: 'ou_alice', name: 'Alice' }] }, retired: { allowed: [], x: 1 } }))
      .toEqual({ chat: { allowed: [{ id: 'ou_alice', name: 'Alice' }], syncChat: '', admission: {} }, retired: { allowed: [], x: 1 } })
    expect(() => sources.validatePolicy({ chat: { allowed: [{ id: 'alice' }] } })).toThrow()
    expect(sources.policyPart('chat')).toEqual({ allowed: [{ id: 'ou_alice' }], syncChat: '', admission: {} })
    expect(sources.policyPart('alpha')).toEqual({ allowed: [], admission: {} })
    sources.register(probe)
    expect(sources.policyPart('probe')).toBeUndefined()
  })
  it('allows a reply only on a Channel whose Source still listens to its chat', () => {
    const settings = SettingsSchema.parse({ sources: { chat: { enabled: true, config: { chats: [{ chatId: 'oc_team', listen: 'mentions' }], directMessages: false } } } })
    const sources = new SourceRegistry(() => settings)
    expect(sources.channelAllowed({ source: 'chat', address: { chatId: 'oc_team' } })).toBe(false)
    sources.register(chatKind); sources.register(alpha)
    expect(sources.channelAllowed({ source: 'chat', address: { chatId: 'oc_team' } })).toBe(true)
    expect(sources.channelAllowed({ source: 'chat', address: { chatId: 'oc_other' } })).toBe(false)
    expect(sources.channelAllowed(chatChannel('oc_dm', 'om_1', true))).toBe(false)
    expect(sources.channelAllowed({ source: 'alpha', address: { room: '7' } })).toBe(true)
  })
  it('delivers a reply to a direct message under the default settings', async () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(chatKind)
    const trigger = chatTrigger({ messageId: 'om_dm', chatId: 'oc_dm', direct: true, senderId: 'ou_alice', text: 'fix it' })
    const channel = trigger.channel!
    expect(channel.address).toEqual({ chatId: 'oc_dm', messageId: 'om_dm', direct: 'true' })
    expect(sources.channelAllowed(channel)).toBe(true)
    const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
    const run = vi.spyOn(commands, 'run').mockResolvedValue('ok')
    const reply: OutboundMessage = { id: 'reply-1', channel, text: 'Done', kind: 'reply' }
    expect(await sources.send(reply, commands)).toBe('sent')
    expect(run.mock.calls[0]![1]).toEqual(['reply', 'om_dm', 'Done'])
  })
})
