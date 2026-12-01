import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { Prompts, composePrompt, defaultPrompts, policySection, promptParts, type PromptConfig } from '../src/app/prompts.ts'
import { KV } from '../src/kv.ts'
import { SettingsSchema, policyVersion } from '../src/policy.ts'
import { guides, handoffPolicy, mainAdmissionPolicy, masterPrompt, sharedPrompt, workerPrompt } from '../src/app/context.ts'
import { promptFile } from '../src/app/skill-files.ts'
import { packagePath } from '../src/infra/paths.ts'
import type { Variable } from '../src/app/execution-environment.ts'

const variables = (): Variable[] => [{ key: 'DSH_SUPERAGENT_DIR', value: '/srv/work/fix-1', description: { zh: '执行目录', en: 'Ticket directory' }, owner: 'executor' }]
const ENVIRONMENT_LINE = '- DSH_SUPERAGENT_DIR = "/srv/work/fix-1": Ticket directory.'
const promptsOf = (store: Store) => new Prompts(store, variables)

function withStore(body: (store: Store, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'prompts-')); const store = new Store(join(dir, 'db'))
  try { body(store, dir) } finally { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
}

it('assembles every role from fixed sections around the team sections', () => {
  const config = { communication: 'Say little.', scope: '', delivery: 'Attach screenshots.', skills: {} }
  for (const role of ['orchestrator', 'worker'] as const) {
    const names = promptParts(config, role, 'env').map(part => part.name)
    expect(names).toEqual(['runtime/shared', `runtime/${role}`, 'communication', 'delivery', 'runtime/subscriptions', 'runtime/replies', role === 'orchestrator' ? 'runtime/dispatch' : 'runtime/work', ...role === 'orchestrator' ? ['runtime/admission'] : [], 'runtime/handoff', 'runtime/environment'])
    const prompt = composePrompt(config, role)
    for (const fixed of [sharedPrompt, role === 'orchestrator' ? masterPrompt : workerPrompt, guides.subscriptions!, guides.replies!, handoffPolicy(role)]) expect(prompt).toContain(fixed)
    expect(prompt.endsWith(handoffPolicy(role))).toBe(true)
  }
  expect(composePrompt(config, 'orchestrator')).toContain(mainAdmissionPolicy)
  expect(composePrompt(config, 'worker')).not.toContain(mainAdmissionPolicy)
})

it('reads a prompt file whatever its line ends and blank lines, and names a missing or empty one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-file-'))
  const name = (file: string) => relative(packagePath('prompts'), join(dir, file))
  try {
    writeFileSync(join(dir, 'crlf.md'), 'One.\r\nTwo. \r\n \t\r\n\r\nThree.\r\n')
    writeFileSync(join(dir, 'blank.md'), ' \n\t\n')
    expect(promptFile(name('crlf'))).toBe('One. Two.\nThree.')
    expect(() => promptFile(name('blank'))).toThrow(`Empty packaged file: ${join(dir, 'blank.md')}`)
    expect(() => promptFile(name('absent'))).toThrow(`Missing packaged file: ${join(dir, 'absent.md')}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it.each(['orchestrator', 'worker'] as const)('ends the %s prompt with handoff rules, execution environment, and Policy for orchestrator', role => {
  withStore(store => {
    const prompts = promptsOf(store)
    const composed = prompts.compose(defaultPrompts(), role)
    expect(composed).toContain(`${handoffPolicy(role)}\n\nExecution environment`)
    if (role === 'worker') expect(composed.endsWith(ENVIRONMENT_LINE)).toBe(true)
    else expect(composed.endsWith(`${ENVIRONMENT_LINE}\n\n${policySection(store.settings()).text}`)).toBe(true)
  })
})

it('lists setup waiting message before deployment setup finishes, and reads historical persisted revisions', () => {
  withStore(store => {
    expect(new Prompts(store, () => undefined).compose(defaultPrompts(), 'worker')).toContain('dsh-superagent is waiting for setup')
    const custom: PromptConfig = { ...defaultPrompts(), communication: 'Concise only.' }
    store.set(KV.prompts.version(1), { revision: 1, previousRevision: 0, savedAt: '', source: 'defaults', config: custom })
    store.set(KV.prompts.revision, 1)
    expect(promptsOf(store).current()).toMatchObject({ revision: 1, config: custom })
    expect(promptsOf(store).version(1)).toMatchObject({ revision: 1, config: custom })
    expect(() => promptsOf(store).version(99)).toThrow()
  })
})

it('fills generated part templates safely without re-expanding rule text placeholders', () => {
  const edited: PromptConfig = {
    ...defaultPrompts(),
    overrides: {
      'runtime/policy': { text: '## Policy\nRules of {version} in {mode} mode:\n{rules}' },
      'runtime/policy/none': { text: '## Policy\n{version}, {mode}: nothing to accept.' },
    },
  }
  const named = SettingsSchema.parse({ policy: { rules: [{ id: 'x', name: 'X', enabled: true, instruction: 'Keep {mode} and $& as written.' }] } })
  expect(policySection(named, edited)).toEqual({
    key: 'runtime/policy',
    text: `## Policy\nRules of ${policyVersion(named)} in ${named.eval.mode} mode:\n- X (x): Keep {mode} and $& as written.`,
  })
})
