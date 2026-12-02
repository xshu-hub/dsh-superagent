/** Scoped collaborative memory. Source events contain references only; summaries live in slots. */
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

const dimensions = ['report_style', 'diff_policy', 'discussion_tool', 'background', 'project_experience'] as const
const learned = new Set<string>(dimensions.slice(0, 3))
export const memoryRequest = z
  .object({
    operation: z.enum(['list', 'save', 'observe', 'forget', 'pause', 'resume', 'narrow']),
    origin: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Current human event number shown in collaboration memory; required for changes.'),
    scope: z.enum(['personal', 'project']).default('personal'),
    dimension: z.enum(dimensions).optional().describe('diff_policy covers when and how to show a diff; report_style covers receipt format and detail.'),
    condition: z
      .string()
      .trim()
      .max(120)
      .optional()
      .describe('Stable applicability condition. Reuse the exact existing condition for corrections.'),
    previous_condition: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe('For save: previous condition being replaced, if the user refines an existing rule.'),
    value: z.string().trim().max(320).optional(),
    workspace: z
      .string()
      .max(1024)
      .optional()
      .describe(
        'For Router project memory, the registered target directory named by the person, or current if they select this workspace.',
      ),
    corroborates: z
      .boolean()
      .optional()
      .describe(
        'For observe: comparable independent choices in the same circumstances support using this as a reversible default.',
      ),
    generalize: z
      .boolean()
      .optional()
      .describe('For observations only: evidence supports the same conditional choice across repositories.'),
  })
  .strict()
type Request = z.infer<typeof memoryRequest>
export interface MemoryEvent {
  seq: number
  owner: string
  session: string
  message: string
  occasion: string
  day: string
  optionRef: string
}
interface Slot {
  owner: string
  project: string
  dimension: string
  condition: string
  value: string
  state: string
  seq: number
}
const slotWhere = 'owner=? AND project=? AND dimension=? AND condition=?'
const sensitive =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_ -]?key|token|password|secret|密码|密钥)\s*[:=：]\s*\S+|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{10,}/i

/** Owns monotonic human-event references, scoped preferences, provenance and suppression watermarks. */
export class ProfileMemory {
  constructor(
    private readonly db: DatabaseSync,
    private readonly atomic: <T>(fn: () => T) => T,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_origin (seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, session TEXT NOT NULL,
        message TEXT NOT NULL, occasion TEXT NOT NULL, day TEXT NOT NULL, optionRef TEXT NOT NULL, UNIQUE(session,message));
      CREATE INDEX IF NOT EXISTS memory_session ON memory_origin(session,seq);
      CREATE TABLE IF NOT EXISTS memory_target (seq INTEGER PRIMARY KEY, project TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_slot (owner TEXT NOT NULL, project TEXT NOT NULL, dimension TEXT NOT NULL, condition TEXT NOT NULL,
        value TEXT NOT NULL, state TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(owner,project,dimension,condition));
      CREATE TABLE IF NOT EXISTS memory_evidence (owner TEXT NOT NULL, project TEXT NOT NULL, dimension TEXT NOT NULL, condition TEXT NOT NULL,
        seq INTEGER NOT NULL, PRIMARY KEY(owner,project,dimension,condition,seq));
      CREATE INDEX IF NOT EXISTS memory_patterns ON memory_slot(owner,dimension,condition,value);
      CREATE TABLE IF NOT EXISTS memory_cutoff (owner TEXT NOT NULL, project TEXT NOT NULL, dimension TEXT NOT NULL, condition TEXT NOT NULL,
        seq INTEGER NOT NULL, PRIMARY KEY(owner,project,dimension,condition));
    `)
  }
  target(seq: number): string {
    return String(this.db.prepare('SELECT project FROM memory_target WHERE seq=?').get(seq)?.project ?? '')
  }
  bindTarget(seq: number, project: string): string {
    if (!project) throw new Error('Project directory unavailable.')
    this.db
      .prepare('INSERT INTO memory_target VALUES(?,?) ON CONFLICT(seq) DO UPDATE SET project=excluded.project')
      .run(seq, project)
    return project
  }
  record(owner: string, session: string, message: string, occasion: string, at: string, optionRef = ''): MemoryEvent {
    this.db
      .prepare(
        'INSERT INTO memory_origin(owner,session,message,occasion,day,optionRef) VALUES(?,?,?,?,?,?) ON CONFLICT(session,message) DO NOTHING',
      )
      .run(owner, session, message, occasion, at.slice(0, 10), optionRef)
    return this.origin(session, message)!
  }
  origin(session: string, message?: string): MemoryEvent | undefined {
    return (message === undefined
      ? this.db.prepare('SELECT * FROM memory_origin WHERE session=? ORDER BY seq DESC LIMIT 1').get(session)
      : this.db
          .prepare('SELECT * FROM memory_origin WHERE session=? AND message=?')
          .get(session, message)) as unknown as MemoryEvent | undefined
  }
  private slots(owner: string, project: string): Slot[] {
    return this.db
      .prepare('SELECT * FROM memory_slot WHERE owner=? AND project IN (?,?) ORDER BY project,dimension,condition')
      .all(owner, '', project) as unknown as Slot[]
  }
  private evidence(s: Pick<Slot, 'owner' | 'project' | 'dimension' | 'condition'>) {
    return this.db
      .prepare(
        `SELECT o.session,o.message,o.optionRef,o.occasion,o.day FROM memory_evidence e JOIN memory_origin o USING(seq)
      WHERE e.owner=? AND e.project=? AND e.dimension=? AND e.condition=? ORDER BY seq`,
      )
      .all(s.owner, s.project, s.dimension, s.condition)
  }
  view(owner: string, project: string, manage = false, task = '') {
    if (!manage) {
      // Rank only this owner's visible scopes. Match words and Chinese bigrams against
      // the applicability condition so recent routine items cannot bury a rare matching rule.
      const terms = new Set<string>()
      for (const token of task.toLowerCase().slice(0, 2400).match(/[\p{Script=Han}]+|[\p{L}\d_-]{2,}/gu) ?? []) {
        if (/^\p{Script=Han}/u.test(token)) {
          for (let i = 1; i < token.length && terms.size < 64; i++) terms.add(token.slice(i - 1, i + 1))
        } else {
          terms.add(token)
        }
        if (terms.size >= 64) break
      }
      const active = this.db
        .prepare(
          `SELECT s.* FROM memory_slot s
        WHERE s.owner=? AND s.project IN ('',?) AND s.state IN ('explicit','inferred')
        AND NOT EXISTS (SELECT 1 FROM memory_slot g WHERE g.owner=s.owner AND g.dimension=s.dimension
          AND g.condition='*' AND g.state='paused' AND (g.project=s.project OR (s.project='' AND g.project=?)))
        AND (s.project<>'' OR NOT EXISTS (SELECT 1 FROM memory_slot p WHERE p.owner=s.owner AND p.project=? AND p.project<>''
          AND p.dimension=s.dimension AND p.condition=s.condition AND p.state<>'candidate'))
        ORDER BY (SELECT count(*) FROM json_each(?) t WHERE instr(lower(s.condition),t.value)>0) DESC,
          s.state='explicit' DESC, s.project<>'' DESC, s.seq DESC, s.dimension, s.condition LIMIT 12`,
        )
        .all(owner, project, project, project, JSON.stringify([...terms])) as unknown as Slot[]
      return active
        .sort((a, b) => a.dimension.localeCompare(b.dimension) || a.condition.localeCompare(b.condition))
        .map((s) => ({
          scope: s.project || 'personal',
          dimension: s.dimension,
          condition: s.condition,
          value: s.value,
          basis: s.state,
          sources: undefined,
        }))
    }
    return this.managed(owner, project)
  }
  managed(owner: string, project: string, includeSuppressedPersonal = false) {
    const rows = this.slots(owner, project)
    const effective = (s: Slot) => {
      if (!['explicit', 'inferred'].includes(s.state)) return false
      return !rows.some(
        (other) =>
          other.dimension === s.dimension &&
          ((other.state === 'paused' && (other.project === s.project || (!s.project && other.project === project))) ||
            (!s.project && other.project && other.condition === s.condition && other.state !== 'candidate')),
      )
    }
    return rows
      .filter(
        (s) =>
          s.state !== 'forgotten' &&
          (includeSuppressedPersonal ||
            s.project ||
            !rows.some(
              (other) =>
                other.project &&
                other.dimension === s.dimension &&
                (other.state === 'paused' || (other.condition === s.condition && other.state === 'forgotten')),
            )),
      )
      .map((s) => ({
        scope: s.project || 'personal',
        dimension: s.dimension,
        condition: s.condition,
        value: s.value,
        basis: s.state,
        version: s.seq,
        effective: effective(s),
        sources: this.evidence(s),
      }))
  }
  apply(event: MemoryEvent, target: string, input: Request, humanText = '') {
    if (input.operation === 'list') return { entries: this.view(event.owner, target, true) }
    if (input.origin !== event.seq)
      throw new Error('Human source changed or missing; reread the current message before changing memory.')
    if (!input.dimension) throw new Error('Choose a memory dimension.')
    const project =
      input.scope === 'project' || input.operation === 'narrow' || input.operation === 'observe' ? target : ''
    if (!project && (input.scope === 'project' || ['observe', 'narrow'].includes(input.operation)))
      throw new Error('A resolved target project is required.')
    const { owner, seq } = event,
      dimension = input.dimension
    if (dimension === 'project_experience' && !project) throw new Error('Project experiences require project scope.')
    if (input.operation === 'observe' && !learned.has(dimension))
      throw new Error('This dimension requires explicit evidence.')
    const value = input.value ?? ''
    if ([value, input.condition, input.previous_condition].some((text) => text && sensitive.test(text)))
      throw new Error('Omit credentials from memory.')
    if (['observe', 'save'].includes(input.operation) && !value) throw new Error('A concise value is required.')
    return this.atomic(() => {
      const slots = this.slots(owner, project)
      const matching = slots.filter((s) => s.dimension === dimension)
      const sourceScope = input.operation === 'narrow' ? '' : project
      let relevant = matching.filter((s) => s.project === sourceScope && s.condition !== '*' && s.state !== 'forgotten')
      if (input.operation === 'forget' && project && !relevant.length) {
        relevant = matching.filter((s) => !s.project && s.condition !== '*' && s.state !== 'forgotten')
      }
      const broad = ['pause', 'resume'].includes(input.operation)
      if (!broad && !input.condition && relevant.length > 1)
        throw new Error('Multiple conditions match; specify the intended condition.')
      const condition = broad ? '*' : input.condition || relevant[0]?.condition || 'default'
      if (!broad && condition === '*') throw new Error('Reserved condition.')
      const keys = (scope: string) => [owner, scope, dimension, condition] as const
      const get = (scope: string) => matching.find((s) => s.project === scope && s.condition === condition)
      const clear = (scope: string) =>
        this.db.prepare('DELETE FROM memory_evidence WHERE ' + slotWhere).run(...keys(scope))
      const suppress = (scope: string, key = condition) =>
        this.db
          .prepare(
            `INSERT INTO memory_cutoff VALUES(?,?,?,?,?)
        ON CONFLICT(owner,project,dimension,condition) DO UPDATE SET seq=max(seq,excluded.seq)`,
          )
          .run(owner, scope, dimension, key, seq)
      const put = (scope: string, state: string, text = '') =>
        this.db
          .prepare(
            `INSERT INTO memory_slot VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(owner,project,dimension,condition) DO UPDATE SET value=excluded.value,state=excluded.state,seq=excluded.seq`,
          )
          .run(...keys(scope), text, state, seq)
      const add = (scope: string) =>
        this.db.prepare('INSERT OR IGNORE INTO memory_evidence VALUES(?,?,?,?,?)').run(...keys(scope), seq)
      const existing = get(project)
      if ((existing?.seq ?? 0) >= seq || (broad && matching.some((s) => s.project === project && s.seq > seq))) {
        return { status: 'already handled or superseded' }
      }
      const gates = matching.filter((s) => s.condition === '*' && s.project === project)
      if (!broad && gates.some((s) => s.seq > seq || s.state === 'paused'))
        throw new Error('Learning is paused or the event is stale; explicitly resume first.')
      if (!broad && gates.some(s => s.seq === seq) && ['save', 'observe', 'narrow'].includes(input.operation) &&
        !(input.operation === 'save' && value && humanText.includes(value))) {
        throw new Error('Resuming learning does not restore cleared preferences. To set a new rule in the same message, quote the new preference from the current human message as its value.')
      }
      // Withdraw a derived personal default if a project withdraws evidence that supported it.
      // Explicit personal statements have independent authority and keep their own sources.
      const retireDerived = (key: string) => {
        if (!project) return
        const derived = this.db
          .prepare(
            `SELECT 1 FROM memory_slot s JOIN memory_evidence p USING(owner,project,dimension,condition)
          JOIN memory_evidence e ON e.owner=p.owner AND e.dimension=p.dimension AND e.condition=p.condition AND e.seq=p.seq
          WHERE s.owner=? AND s.project='' AND s.dimension=? AND s.condition=? AND s.state='inferred' AND e.project=? LIMIT 1`,
          )
          .get(owner, dimension, key, project)
        if (!derived) return
        this.db.prepare('DELETE FROM memory_evidence WHERE ' + slotWhere).run(owner, '', dimension, key)
        this.db
          .prepare("UPDATE memory_slot SET value='',state='forgotten',seq=max(seq,?) WHERE " + slotWhere)
          .run(seq, owner, '', dimension, key)
        suppress('', key)
      }
      if (broad) {
        if (input.operation === 'resume') {
          put(project, 'forgotten')
        } else {
          for (const s of matching.filter((s) => s.project === project && s.condition !== '*'))
            retireDerived(s.condition)
          this.db
            .prepare('DELETE FROM memory_evidence WHERE owner=? AND project=? AND dimension=?')
            .run(owner, project, dimension)
          this.db
            .prepare(
              "UPDATE memory_slot SET value='',state='forgotten',seq=? WHERE owner=? AND project=? AND dimension=? AND seq<=?",
            )
            .run(seq, owner, project, dimension, seq)
          put(project, 'paused')
        }
        return { status: input.operation === 'resume' ? 'learning resumed' : 'learning paused', scope: project || 'personal',
          dimension, previousValuesCleared: true, restoredEntries: 0 }
      } else if (input.operation === 'forget') {
        retireDerived(condition)
        suppress(project)
        clear(project)
        put(project, 'forgotten')
      } else if (input.operation === 'narrow') {
        const personal = get('')
        if (!personal?.value || personal.seq >= seq) throw new Error('No current personal entry to narrow.')
        clear(project)
        this.db
          .prepare(
            `INSERT OR IGNORE INTO memory_evidence SELECT owner,?,dimension,condition,seq FROM memory_evidence WHERE ${slotWhere}`,
          )
          .run(project, ...keys(''))
        suppress('')
        clear('')
        put('', 'forgotten')
        put(project, personal.state, personal.value)
        add(project)
      } else if (input.operation === 'save') {
        if (input.previous_condition && input.previous_condition !== condition) {
          const previous = matching.find((s) => s.project === project && s.condition === input.previous_condition)
          if (!previous?.value || previous.seq >= seq)
            throw new Error('Previous condition missing or superseded; inspect the current entries.')
          retireDerived(previous.condition)
          suppress(project, previous.condition)
          this.db
            .prepare('DELETE FROM memory_evidence WHERE ' + slotWhere)
            .run(owner, project, dimension, previous.condition)
          this.db
            .prepare("UPDATE memory_slot SET value='',state='forgotten',seq=? WHERE " + slotWhere)
            .run(seq, owner, project, dimension, previous.condition)
        }
        if (existing?.value !== value) {
          retireDerived(condition)
          clear(project)
        }
        put(project, 'explicit', value)
        add(project)
      } else {
        if (existing?.state === 'explicit') return { status: 'explicit preference retained' }
        if (existing?.value !== value) {
          retireDerived(condition)
          clear(project)
        }
        add(project)
        const evidence = this.evidence({ owner, project, dimension, condition })
        const independent =
          new Set(evidence.map((e) => e.occasion)).size > 1 && new Set(evidence.map((e) => e.day)).size > 1
        const confirmed =
          independent && (input.corroborates || (existing?.state === 'inferred' && existing.value === value))
        put(project, confirmed ? 'inferred' : 'candidate', value)
        const personal = get('')
        let appliedPersonally = false
        const personalGate = matching.find((s) => !s.project && s.condition === '*')
        if (
          input.generalize &&
          personal?.state !== 'explicit' &&
          (!personal || personal.seq < seq) &&
          personalGate?.state !== 'paused'
        ) {
          const cutoff = this.db.prepare('SELECT seq FROM memory_cutoff WHERE ' + slotWhere).get(...keys(''))
          const after = Math.max(Number(cutoff?.seq ?? 0), personalGate?.seq ?? 0)
          const supports = this.db
            .prepare(
              `SELECT DISTINCT e.project,o.day,o.occasion FROM memory_slot s JOIN memory_evidence e USING(owner,project,dimension,condition)
            JOIN memory_origin o ON o.seq=e.seq WHERE s.owner=? AND s.dimension=? AND s.condition=? AND s.value=? AND s.project<>'' AND e.seq>?`,
            )
            .all(owner, dimension, condition, value, after)
          if (
            new Set(supports.map((e) => e.project)).size > 1 &&
            new Set(supports.map((e) => e.day)).size > 1 &&
            new Set(supports.map((e) => e.occasion)).size > 1
          ) {
            clear('')
            put('', 'inferred', value)
            appliedPersonally = true
            this.db
              .prepare(
                `INSERT OR IGNORE INTO memory_evidence SELECT e.owner,'',e.dimension,e.condition,e.seq FROM memory_evidence e
              JOIN memory_slot s USING(owner,project,dimension,condition) WHERE s.owner=? AND s.dimension=? AND s.condition=? AND s.value=? AND s.project<>'' AND e.seq>?`,
              )
              .run(owner, dimension, condition, value, after)
          }
        }
        return {
          status: 'recorded', scope: project, dimension, condition,
          basis: confirmed ? 'inferred' : 'candidate',
          projectDefault: Boolean(confirmed),
          personalDefaultCreated: appliedPersonally,
        }
      }
      return { status: 'recorded', scope: project || 'personal', dimension, condition }
    })
  }
}
