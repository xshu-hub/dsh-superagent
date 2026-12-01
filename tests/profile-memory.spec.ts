import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ProfileMemory, memoryRequest, type MemoryEvent } from '../src/app/profile-memory.ts'
import { memoryProject, SessionMemory } from '../src/app/session-memory.ts'
import { Store } from '../src/app/store.ts'

let dir: string, store: Store, memory: ProfileMemory
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sa-memory-'))
  store = new Store(join(dir, 'state.db'))
  memory = new ProfileMemory(store.db, (f) => store.atomic(f))
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
})
const human = (n: number, chat = 'router', owner = 'alice') =>
  memory.record(owner, chat, 'input-' + n, 'work-' + n, `2026-12-${String(n).padStart(2, '0')}`)
const change = (e: MemoryEvent, project: string, action: string, extra = {}) =>
  memory.apply(
    e,
    project,
    memoryRequest.parse({
      operation: action,
      origin: e.seq,
      scope: 'project',
      dimension: 'discussion_tool',
      condition: 'design discussion',
      corroborates: true,
      ...extra,
    }),
  )
const values = (project: string, owner = 'alice') => memory.view(owner, project).map((s) => s.value)

it('separates owners and projects and re-reads the corrected value at the next decision', () => {
  const a = human(1, 'worker-a')
  change(a, 'repo-a', 'save', { value: 'agy' })
  expect(values('repo-a')).toEqual(['agy'])
  expect(values('repo-b')).toEqual([])
  expect(values('repo-a', 'bob')).toEqual([])
  change(human(2), 'repo-a', 'save', { value: 'tool-b' })
  change(a, 'repo-a', 'save', { value: 'late write' })
  expect(values('repo-a')).toEqual(['tool-b'])
  expect(memory.view('alice', 'repo-a', true)[0]?.sources?.[0]?.message).toBe('input-2')
})

it('counts a relayed choice once, promotes independent evidence in scope, then generalizes with cross-project evidence', () => {
  const e = human(1)
  change(e, 'a', 'observe', { value: 'agy', generalize: true })
  expect(human(1).seq).toBe(e.seq)
  change(e, 'a', 'observe', { value: 'agy', generalize: true })
  expect(values('a')).toEqual([])
  expect(memory.view('alice', 'a', true)[0]?.sources).toHaveLength(1)
  change(human(2), 'a', 'observe', { value: 'agy', generalize: true })
  expect(values('a')).toEqual(['agy'])
  expect(values('b')).toEqual([])
  change(human(3), 'b', 'observe', { value: 'agy', generalize: true })
  expect(values('c')).toEqual(['agy'])
})

it('narrows a personal rule atomically and fences old input after forgetting or pausing', () => {
  change(human(1), 'a', 'save', { scope: 'personal', value: 'old' })
  change(human(2), 'a', 'narrow')
  expect(values('b')).toEqual([])
  const before = human(3, 'worker')
  change(human(4), 'a', 'forget')
  change(before, 'a', 'observe', { value: 'old' })
  expect(memory.view('alice', 'a', true)).toEqual([])
  expect(store.db.prepare("SELECT * FROM memory_slot WHERE value='old'").all()).toEqual([])
  expect(store.db.prepare('SELECT * FROM memory_evidence').all()).toEqual([])
  for (const n of [5, 6]) change(human(n), 'a', 'observe', { value: 'new' })
  expect(values('a')).toEqual(['new'])
  change(human(7), 'a', 'pause')
  expect(() => change(human(8), 'a', 'observe', { value: 'different wording' })).toThrow(/paused/)
  expect(values('a')).toEqual([])
  change(human(9), 'a', 'resume')
  for (const n of [10, 11]) change(human(n), 'a', 'observe', { value: 'relearned' })
  expect(values('a')).toEqual(['relearned'])
})

it('shares repository identity across worktrees and isolates same-named directories', () => {
  const a = join(dir, 'one', 'pay'),
    b = join(dir, 'two', 'pay'),
    tree = join(dir, 'worker-a')
  mkdirSync(a, { recursive: true })
  mkdirSync(b, { recursive: true })
  execFileSync('git', ['init', '-q', a])
  writeFileSync(join(a, 'readme'), 'sample')
  execFileSync('git', ['-C', a, 'add', '.'])
  execFileSync('git', ['-C', a, '-c', 'user.name=test', '-c', 'user.email=test@example.net', 'commit', '-qm', 'init'])
  execFileSync('git', ['-C', a, 'worktree', 'add', '--quiet', '--detach', tree])
  expect(memoryProject(a)).toBe(memoryProject(tree))
  expect(memoryProject(a)).not.toBe(memoryProject(b))
})

it('requires comparable choices as well as repeated occasions and keeps candidates out of model requests', () => {
  for (const n of [1, 2, 3]) change(human(n), 'a', 'observe', { value: 'brief', corroborates: false })
  expect(values('a')).toEqual([])
  expect(memory.view('alice', 'a', true)[0]?.sources).toHaveLength(3)
  change(human(4), 'a', 'observe', { value: 'brief' })
  expect(values('a')).toEqual(['brief'])
})

it('atomically replaces a condition and leaves newer entries intact when a stale pause arrives', () => {
  change(human(1), 'a', 'save', { value: 'old' })
  const stale = human(2)
  change(human(3), 'a', 'save', {
    previous_condition: 'design discussion',
    condition: 'architecture reviews',
    value: 'new',
  })
  change(stale, 'a', 'pause')
  expect(values('a')).toEqual(['new'])
  const listed = memory.view('alice', 'a', true)
  expect(listed.map((s) => s.condition)).toEqual(['architecture reviews'])
  expect(listed[0]?.sources?.map((e) => e.message)).toEqual(['input-3'])
})

it('withdraws a derived personal rule when its source is forgotten and ignores pre-deletion evidence', () => {
  for (const [day, project] of [
    [1, 'a'],
    [2, 'b'],
  ] as const)
    change(human(day), project, 'observe', { value: 'brief', generalize: true })
  expect(values('c')).toEqual(['brief'])
  change(human(3), 'a', 'forget')
  expect(values('c')).toEqual([])
  change(human(4), 'd', 'observe', { value: 'brief', generalize: true })
  expect(values('c')).toEqual([])
  change(human(5), 'e', 'observe', { value: 'brief', generalize: true })
  change(human(6), 'f', 'observe', { value: 'brief', generalize: true })
  const sources = memory.view('alice', 'c', true)[0]?.sources
  expect(sources?.map((e) => e.message)).toEqual(['input-4', 'input-5', 'input-6'])
})

it('forgets one inherited condition locally without revealing it on inspection or touching siblings', () => {
  change(human(1), 'a', 'save', { scope: 'personal', value: 'one' })
  change(human(2), 'a', 'save', { scope: 'personal', condition: 'review', value: 'two' })
  expect(() => change(human(3), 'a', 'forget', { condition: undefined })).toThrow(/Multiple conditions/)
  change(human(4), 'a', 'forget')
  expect(values('a')).toEqual(['two'])
  expect(memory.view('alice', 'a', true).map((s) => s.value)).toEqual(['two'])
  expect(values('b').sort()).toEqual(['one', 'two'])
})

it('shares a private profile across actual session bindings, refreshes context and bounds automatic injection', async () => {
  const service = new SessionMemory({} as never, store, 'private')
  const chat = (id: string) => ({ id, session: { id, snapshotEvents: () => [] } }) as never
  const router = chat('router'),
    worker = chat('worker')
  const send = (a: never, id: string) => service.capture(a, { id, source: { kind: 'user', rpcId: id } } as never)
  send(router, 'u1')
  send(worker, 'u2')
  const save = (agent: never, seq: number, value: string) =>
    service.tool(agent).execute(
      memoryRequest.parse({
        operation: 'save',
        origin: seq,
        dimension: 'discussion_tool',
        condition: 'architecture',
        value,
      }),
      new AbortController().signal,
    )
  await save(router, memory.origin('router')!.seq, 'tool-a')
  expect(service.context(worker)).toContain('tool-a')
  await save(worker, memory.origin('worker')!.seq, 'tool-b')
  expect(service.context(router)).toContain('tool-b')
  expect(service.context(router)).not.toContain('tool-a')
  for (let i = 1; i <= 15; i++) change(human(i), 'a', 'save', { condition: 'task-' + i, value: String(i) })
  expect(memory.view('alice', 'a')).toHaveLength(12)
  expect(memory.view('alice', 'a', true)).toHaveLength(15)
})

it('recalls an older scoped condition when recent unrelated items fill the prompt budget', () => {
  change(human(1), 'a', 'save', { condition: '季度发版预热', value: '核实上一次的故障是否已解除' })
  for (let i = 2; i <= 16; i++) change(human(i), 'a', 'save', { condition: '日常工作' + i, value: '常规约定' })
  expect(values('a')).not.toContain('核实上一次的故障是否已解除')
  expect(memory.view('alice', 'a', false, '准备下次季度发版').map((s) => s.value)).toContain(
    '核实上一次的故障是否已解除',
  )
  expect(memory.view('alice', 'b', false, '准备下次季度发版')).toEqual([])
})

it('preserves a correction, its source and a deletion watermark when the store is reopened', () => {
  const old = human(1, 'worker')
  change(old, 'a', 'save', { value: 'old tool' })
  const correction = human(2)
  change(correction, 'a', 'save', { value: 'current tool' })
  change(old, 'b', 'save', { value: 'obsolete' })
  change(human(3), 'b', 'forget')
  store.close()
  store = new Store(join(dir, 'state.db'))
  memory = new ProfileMemory(store.db, f => store.atomic(f))
  const replay = human(1, 'worker')
  expect(replay.seq).toBe(old.seq)
  change(replay, 'a', 'save', { value: 'old tool' })
  change(replay, 'b', 'observe', { value: 'obsolete' })
  expect(values('a')).toEqual(['current tool'])
  expect(memory.view('alice', 'a', true)[0]?.sources?.map(s => s.message)).toEqual([correction.message])
  expect(memory.view('alice', 'b', true)).toEqual([])
})

it('keeps repeated choices provisional across a single occasion or a single day', () => {
  for (const [project, occasions, dates] of [
    ['same-task', ['ticket-1', 'ticket-1'], ['2026-12-01', '2026-12-02']],
    ['same-day', ['ticket-2', 'ticket-3'], ['2026-12-02', '2026-12-02']],
  ] as const) {
    for (const [i, occasion] of occasions.entries()) {
      const e = memory.record('alice', project, 'choice-' + i, occasion, dates[i]!)
      change(e, project, 'observe', { value: 'brief' })
    }
    expect(values(project)).toEqual([])
    expect(memory.view('alice', project, true).map(s => s.basis)).toEqual(['candidate'])
  }
})

it('allows learning after resume and requires a fresh instruction to set a default in that same message', () => {
  change(human(1), 'a', 'save', { value: 'show the full diff' })
  change(human(2), 'a', 'pause')
  const resume = human(3)
  change(resume, 'a', 'resume')
  const input = memoryRequest.parse({ operation: 'save', scope: 'project', dimension: 'discussion_tool',
    condition: 'design discussion', origin: resume.seq, value: 'show the full diff' })
  expect(() => memory.apply(resume, 'a', input, '恢复学习')).toThrow(/does not restore/)
  expect(values('a')).toEqual([])
  expect(store.db.prepare('SELECT count(*) AS n FROM memory_evidence').get()?.n).toBe(0)
  memory.apply(resume, 'a', { ...input, value: '先展示摘要' }, '恢复学习，今后请先展示摘要')
  expect(values('a')).toEqual(['先展示摘要'])
})

it('isolates unattributed sessions and accepts only real user inputs for authorship', async () => {
  const service = new SessionMemory({} as never, store)
  const agent = (id: string) => ({ id, session: { snapshotEvents: () => [] } }) as never
  const one = agent('chat-1'),
    two = agent('chat-2')
  const capture = (a: never, id: string, kind: string) => service.capture(a, { id, source: { kind } } as never)
  capture(one, 'm1', 'user')
  const event = memory.origin('chat-1')!
  await service
    .tool(one)
    .execute(
      memoryRequest.parse({ operation: 'save', origin: event.seq, dimension: 'background', value: 'reviewer' }),
      new AbortController().signal,
    )
  capture(two, 'relay', 'dsh-superagent')
  expect(service.context(two)).toBe('')
  capture(two, 'm2', 'user')
  expect(service.context(two)).not.toContain('reviewer')
})

it('treats choosing an offered format as project evidence and honors a separate explicit standing instruction', async () => {
  const sessionId = 'review-chat'
  const workspaceRegistry = { list: () => [{ path: dir, sessionIds: [sessionId] }] }
  const service = new SessionMemory({ workspaceRegistry } as never, store, 'single-user')
  const offer = { type: 'assistant/message', data: { message: { id: 'offer', content: [{ type: 'text', text: 'A 简版，B 详版。' }] } } }
  const answer = (id: string, text: string) => {
    const message = { id, source: { kind: 'user', rpcId: id }, content: [{ type: 'text', text }] }
    const agent = { id: sessionId, session: { id: sessionId, snapshotEvents: () => [offer, { type: 'user/message', data: message }] } } as never
    service.capture(agent, message as never)
    const event = memory.origin(sessionId)!
    return { event, write: (operation: 'save' | 'observe') => service.tool(agent).execute(memoryRequest.parse({
      origin: event.seq, operation, dimension: 'report_style', condition: '文案小改', value: '简版',
      scope: operation === 'save' ? 'personal' : 'project', workspace: 'current',
    }), new AbortController().signal) }
  }
  const choice = answer('selection', '我选 A。现在给我一条示例回执。')
  await expect(choice.write('save')).rejects.toThrow(/selected an offered option/)
  await expect(choice.write('observe')).resolves.toMatchObject({ basis: 'candidate', projectDefault: false, personalDefaultCreated: false })
  const project = memoryProject(dir)
  expect(memory.view(choice.event.owner, project)).toEqual([])
  expect(memory.view(choice.event.owner, project, true)[0]).toMatchObject({ basis: 'candidate', sources: [{ optionRef: 'offer' }] })
  expect(memory.view(choice.event.owner, '', true)).toEqual([])
  await answer('standing', '我选 A。以后各个项目的文案小改都用这个格式。').write('save')
  expect(memory.view(choice.event.owner, '')[0]?.basis).toBe('explicit')
})
