import { expect, it, vi } from 'vitest'
import { admissionContext, threadWindow } from '../src/sources/admission-context.ts'
import { Commands } from '../src/infra/commands.ts'
import type { ContextMessage, SourceKind } from '../src/sources/kind.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { SettingsSchema } from '../src/policy.ts'
import { testDeployment } from './fixtures/deployment.ts'
import type { Trigger } from '../src/core/index.ts'
import { z } from 'zod'

const message = (index: number): ContextMessage => ({ id: `m_${index}`, from: 'local', at: String(index), text: `Message ${index}` })

it('returns the thread opening and trigger neighbors with exact internal and trailing gaps', () => {
  const result = threadWindow(Array.from({ length: 40 }, (_, i) => message(i)), 'm_25')
  expect(result.entries.map((item: { position: number }) => item.position)).toEqual([1, 2, 3, 4, 5, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31])
  expect(result.entries[5]?.omitted_before).toBe(15)
  expect(result.omitted_after).toBe(9)
  expect(result.source_found).toBe(true)
})

it('deduplicates overlapping windows and reports an absent source without inventing neighbors', () => {
  const messages = Array.from({ length: 12 }, (_, i) => message(i))
  expect(threadWindow(messages, 'm_3').entries.map((item: { position: number }) => item.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  expect(threadWindow(messages, 'm_absent')).toMatchObject({ source_found: false, loaded_messages: 12, omitted_after: 7 })
})

it('retains pagination limits and exact loaded counts rather than claiming complete history', async () => {
  const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
  const read = vi.fn(async (cursor?: string) => ({
    messages: cursor ? [message(2), message(3)] : [message(0), message(1)],
    next: 'next-cursor',
    body: {},
  }))
  const mockKind: SourceKind = {
    kind: 'mock',
    title: { zh: 'Mock', en: 'Mock' },
    description: { zh: 'Mock', en: 'Mock' },
    schema: z.object({}),
    fields: [],
    health: [],
    threadContext: {
      messageId: () => 'm_9',
      read: (_commands, _trigger, _part, cursor) => read(cursor),
    },
  }
  const trigger: Trigger = {
    id: 'event', source: 'mock', threads: [{ source: 'mock', id: 'thread-1' }],
    actor: { source: 'mock', id: 'local' }, human: true, text: 'Trigger', at: '', meta: {},
  }
  const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { mock: { enabled: true, config: {} } } }))
  sources.register(mockKind)
  const result = await admissionContext(sources.threadContext(trigger)!, commands, 1)
  expect(result).toMatchObject({ complete: false, next: 'next-cursor', window: { loaded_messages: 2, source_found: false } })
  expect(read).toHaveBeenCalledTimes(1)
})

it('marks complete history when the source context reader returns no next page cursor', async () => {
  const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
  const mockKind: SourceKind = {
    kind: 'mock',
    title: { zh: 'Mock', en: 'Mock' },
    description: { zh: 'Mock', en: 'Mock' },
    schema: z.object({}),
    fields: [],
    health: [],
    threadContext: {
      messageId: () => 'm_5',
      read: async () => ({ messages: [0, 1, 2, 3, 4, 5].map(message), status: 'chat_neighbours', body: {} }),
    },
  }
  const trigger: Trigger = {
    id: 'event', source: 'mock', threads: [{ source: 'mock', id: 'thread-1' }],
    actor: { source: 'mock', id: 'local' }, human: true, text: 'Message 5', at: '', meta: {},
  }
  const sources = new SourceRegistry(() => SettingsSchema.parse({}))
  sources.register(mockKind)
  const result = await admissionContext(sources.threadContext(trigger)!, commands, 3)
  expect(result).toMatchObject({ status: 'chat_neighbours', complete: true, window: { source_found: true, loaded_messages: 6 } })
  expect(result.messages.map(item => item.id)).toEqual([0, 1, 2, 3, 4, 5].map(n => `m_${n}`))
})
