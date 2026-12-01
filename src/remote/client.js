import { z } from 'zod/v4'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

export const packageName = '@local/dsh-superagent'
export const namespace = 'superAgent'
const activityPoint = z.strictObject({ id: z.string(), at: z.iso.datetime(), role: z.enum(['router', 'worker']), kind: z.string() })
const activityState = z.enum(['running', 'idle', 'unknown'])
const activityOutput = z.strictObject({ streams: z.array(z.strictObject({ id: z.string(), ticketId: z.string().optional(),
  title: z.string().optional(), updatedAt: z.iso.datetime(), roles: z.strictObject({ router: activityState, worker: activityState }),
  events: z.array(activityPoint).max(32),
})).max(16), limited: z.boolean() })
const opaqueId = z.string().min(1).max(256).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/)
const strict = (name, schema) => ({ mode: 'strict', typeSymbol: `${packageName}#${name}`, create: () => schema })
const replyInput = strict('ReplyTargetInput', z.strictObject({ ticketId: opaqueId }))
export const contribution = createTypertRemoteInfo({ package: packageName, methods: {
  [`${namespace}/openRouter`]: {
    service: namespace, invocation: { kind: 'direct' }, parameters: [],
    result: strict('RouterEntry', z.strictObject({ sessionId: opaqueId, workspaces: z.array(z.strictObject({ id: opaqueId, label: z.string() })) })),
  },
  [`${namespace}/replyTarget`]: {
    service: namespace, invocation: { kind: 'direct' },
    parameters: [{ name: 'request', source: 'json', codec: replyInput, strictCodec: replyInput }],
    result: strict('ReplyTarget', z.strictObject({ sessionId: opaqueId, command: z.string().max(600) })),
  },
  [`${namespace}/activity`]: {
    service: namespace,
    invocation: { kind: 'direct' },
    parameters: [],
    result: { mode: 'strict', typeSymbol: `${packageName}#ActivityProjection`, create: () => activityOutput },
  },
  [`${namespace}/list`]: {
    service: namespace,
    invocation: { kind: 'direct' },
    parameters: [],
    result: { mode: 'strict', typeSymbol: `${packageName}#JsonProjection`, create: () => z.json() },
  },
} }, z)
export const TYPERT_REMOTE = contribution
