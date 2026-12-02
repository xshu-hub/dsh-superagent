/**
 * Scoped Profile & Evidence Ledger (`画像与记忆`) for DSH Superagent.
 *
 * Designed after comparing DSH Market memory plugins (dsh-memory-manager, dsh-hermes-memory,
 * dsh-persona-memory, dsh-memory-brain-plugin), Hermes USER.md/MEMORY.md & hermes-webui,
 * OpenClaw Control UI, LibreChat User Memory, Open WebUI Personalization, and Mem0 OpenMemory.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Icon, type IconName } from './controls.tsx'
import {
  changeMemory,
  loadEvidence,
  loadMemories,
  MemoryApiError,
  type MemoryEntry,
} from './memory-api.ts'
import STYLES from './memory-panel.css?raw'

export interface MemoryPanelProps {
  workspaceId: string | null
  language: 'zh' | 'en'
  initialScope?: 'personal' | 'project'
  workspacePicker?: ReactNode
  onBack(): void
  openSession(id: string): Promise<void>
}

type Lang = 'zh' | 'en'
type ScopeView = 'personal' | 'project' | 'all'
type BasisFilter = 'all' | 'effective' | 'explicit' | 'inferred' | 'candidate' | 'inactive'
type SourceKind = 'manual' | 'worker' | 'router'

interface EvidenceState {
  status: 'loading' | 'ready' | 'unavailable' | 'error'
  excerpt: string
  options: string
  error?: string
}

interface NoticeState {
  tone: 'info' | 'success' | 'error'
  text: string
}

interface PendingOperation {
  id: string
  reviewed: MemoryEntry
}

const MAX_VALUE_LENGTH = 320

/** Mirrors backend credential guardrail in `ProfileMemory` for immediate feedback. */
const SENSITIVE_PATTERN =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_ -]?key|token|password|secret|密码|密钥)\s*[:=：]\s*\S+|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{10,}/i

const DIMENSION_ORDER = [
  'report_style',
  'diff_policy',
  'discussion_tool',
  'background',
  'project_experience',
] as const

interface DimensionMeta {
  icon: IconName
  title: Record<Lang, string>
  desc: Record<Lang, string>
  scopes: readonly ('personal' | 'project')[]
}

const DIMENSIONS: Record<string, DimensionMeta> = {
  report_style: {
    icon: 'review',
    title: { zh: '汇报风格', en: 'Report style' },
    desc: {
      zh: '回执结构、详略程度与交付摘要格式',
      en: 'Receipt format, conciseness, and delivery summary structure',
    },
    scopes: ['personal', 'project'],
  },
  diff_policy: {
    icon: 'file',
    title: { zh: '变更展示策略', en: 'Diff policy' },
    desc: {
      zh: '何时及如何展示代码差异、补丁或文件清单',
      en: 'When and how diffs, patches, or changed file summaries are shown',
    },
    scopes: ['personal', 'project'],
  },
  discussion_tool: {
    icon: 'message',
    title: { zh: '讨论与工具协作', en: 'Discussion & tools' },
    desc: {
      zh: '先确认还是直接执行、沟通方式与常用协作工具习惯',
      en: 'When to clarify vs. execute directly, and collaboration tool habits',
    },
    scopes: ['personal', 'project'],
  },
  background: {
    icon: 'spark',
    title: { zh: '个人背景与角色', en: 'Background & role' },
    desc: {
      zh: '技术栈熟悉度、职责视角与长期协作背景',
      en: 'Technical background, engineering role, and domain familiarity',
    },
    scopes: ['personal', 'project'],
  },
  project_experience: {
    icon: 'branch',
    title: { zh: '项目经验与惯例', en: 'Project conventions' },
    desc: {
      zh: '当前仓库特有的架构约定、构建验证方式与踩坑经验',
      en: 'Repository-specific conventions, workflows, and architectural notes',
    },
    scopes: ['project'],
  },
}

const COPY = {
  zh: {
    back: '返回任务面板',
    title: '画像与记忆',
    refresh: '刷新',
    refreshing: '同步中…',
    scopeTabAria: '记忆范围切换',
    scopePersonal: '个人画像',
    scopeProject: '当前项目',
    scopeAll: '全部对照',
    badgePersonal: '个人跨项目',
    badgeProject: '当前项目',
    statEffective: '生效中',
    statCandidate: '待印证',
    statPaused: '已暂停维度',
    descPersonal:
      '跨项目共享的个人背景与默认协作偏好。若当前项目存在同维度同条件的专属规则，优先按当前项目执行。',
    descProject:
      '仅作用于当前项目仓库的协作规则与项目经验，不会外溢修改其他仓库的显式设置。',
    descProjectMissing:
      '尚未选定项目工作区。请在右上角选择一个已注册的工作区以查看或管理项目专属记忆。',
    descAll:
      '同屏对照个人通用画像与当前项目专属记忆，清晰查看优先级覆盖与来源依据。',
    noProjectBadge: '未选择项目工作区',
    searchPlaceholder: '搜索记忆内容、适用条件、维度或原话摘录…',
    clearSearch: '清除搜索',
    filterAllDims: '全部维度',
    basisAll: '全部状态',
    basisEffective: '生效中',
    basisExplicit: '明确设定',
    basisInferred: '归纳默认',
    basisCandidate: '待印证候选',
    basisInactive: '被覆盖／暂停',
    pausedBannerTitle: '部分维度已暂停自动记忆：',
    pausedBannerHint:
      '暂停期间不会套用或新学该维度偏好。如需恢复，可在 Router 对话中直接说明恢复学习。',
    conditionDefault: '通用默认',
    conditionWhen: '当：{cond}',
    stateExplicit: '明确设定',
    stateInferred: '归纳默认',
    stateCandidate: '待印证候选',
    statePaused: '已暂停学习',
    statusEffective: '生效中',
    statusCandidateHint: '尚未生效 · 需跨日独立印证或手动确认',
    statusOverridden: '当前项目已有专属覆盖',
    statusGated: '受暂停开关限制未生效',
    overriddenByProject: '在当前项目中由专属规则接管：「{value}」',
    jumpToProjectRule: '定位项目规则',
    overridesPersonal: '优先于你的个人通用规则（「{value}」）',
    pausedCardCopy:
      '你已要求暂停该维度的偏好学习与自动套用。若希望重新启用，请在 Router 对话中告知智能体恢复「{dim}」记忆。',
    sourceManual: '面板手动设定',
    sourceWorker: '执行器会话',
    sourceRouter: 'Router 对话',
    manualOnlyNote: '由你在画像与记忆面板中直接设定或纠正',
    sourcesCount: '{count} 条依据',
    inspectEvidence: '查看依据 ({count})',
    hideEvidence: '收起依据 ({count})',
    actionCorrect: '纠正',
    actionConfirmOrEdit: '确认／纠正',
    actionForget: '忘掉',
    editorLabelCorrect: '纠正记忆内容（保存后将作为明确设定生效）',
    editorLabelInferred: '确认保留或修改这条归纳习惯（保存后锁定为明确设定）',
    editorLabelCandidate: '确认或修改这条候选观察（保存后立即转为明确设定生效）',
    editorPlaceholder: '输入准确、简洁的偏好或经验描述（不超过 320 字）…',
    editorShortcut: 'Ctrl/⌘ + Enter 保存 · Esc 取消',
    saveCorrection: '保存设定',
    lockInferredBtn: '锁定为明确设定',
    confirmCandidateBtn: '确认采用',
    saving: '保存中…',
    cancel: '取消',
    reloadLatest: '检阅最新内容',
    staleEditChanged:
      '远端已更新为新版本（「{latest}」）。当前草稿仍绑定你最初审阅的版本，直接提交不会静默覆盖新内容；若需基于新版本修改，请先取消后重新审阅。',
    staleEditRemoved:
      '远端已忘掉或移除该记忆。当前草稿仍绑定你最初审阅的版本；你可先复制草稿内容，再取消编辑。',
    staleForgetChanged:
      '远端已更新为新版本（「{latest}」）。继续提交仍校验你打开删除时的旧版本，不会误删新内容；若需针对新版本操作，请先点「保留」重新审阅。',
    staleForgetRemoved: '远端已移除该条记忆，点击「保留」即可关闭当前确认框。',
    sensitiveError: '请勿在记忆中写入 API Key、Token、密码或私钥等敏感凭据。',
    tooLongError: '记忆内容请控制在 320 个字符以内。',
    emptyValueError: '请输入有效的记忆内容后再保存。',
    forgetTitlePersonal: '确定忘掉这条个人记忆吗？',
    forgetBodyPersonal:
      '忘掉后将立即停止跨项目套用该偏好，并记录水位线防止旧对话再次自动归纳出同一结论。',
    forgetTitleProject: '确定在当前项目中忘掉这条记忆吗？',
    forgetBodyProject:
      '忘掉后当前项目不再套用该规则（同条件的个人默认也不会在本项目回退生效），并防止旧记录重复归纳。',
    confirmForget: '确认忘掉',
    forgetting: '处理中…',
    keepMemory: '保留',
    evidenceHeading: '记忆来源与原始对话依据',
    openSession: '打开会话',
    openingSession: '正在打开…',
    quoteAssistantLabel: '智能体前序上下文／选项',
    quoteUserLabel: '你的原话摘录',
    loadingEvidence: '正在调取原对话摘录…',
    evidenceUnavailable: '原对话文本摘录不可用（会话历史可能已被清理），仍可尝试打开会话核对。',
    retryEvidence: '重试读取',
    savedToast: '已保存并更新为明确记忆。',
    forgottenToast: '已忘掉该条记忆。',
    loadingPanel: '正在读取画像与记忆…',
    emptyPersonalTitle: '暂无个人画像与偏好记录',
    emptyPersonalDesc:
      '当你向 Superagent 明确说明长期习惯，或跨多个项目、不同日期形成一致偏好后，系统会在此汇总你的个人画像，供你随时审阅、纠正或忘掉。',
    emptyProjectTitle: '当前项目暂无专属记忆',
    emptyProjectDesc:
      '在当前仓库的 Router 对话或工单协作中积累的项目惯例、专属汇报要求与观察候选会展示在这里，并附带可追溯的对话依据。',
    switchToProjectCta: '当前项目有 {count} 条记忆，前往查看 →',
    switchToPersonalCta: '个人画像中有 {count} 条记忆，前往查看 →',
    emptyNoWorkspaceTitle: '尚未选择项目工作区',
    emptyNoWorkspaceDesc:
      '请先从顶部工作区选择器中选定一个仓库，即可查看和管理该项目下的专属记忆与依据；或切换至「个人画像」查看跨项目偏好。',
    emptyFilteredTitle: '没有符合当前筛选条件的记忆',
    emptyFilteredDesc: '尝试清空搜索词或切换维度与状态筛选条件。',
    resetFilters: '重置筛选条件',
    errForbiddenTitle: '未启用本地单用户记忆管理',
    errForbiddenDesc:
      '需在单用户私有 Web 配置中设置 localMemoryOwner，才能在浏览器面板与聊天会话之间共享并管理画像与记忆。',
    errWorkspaceMissing: '所选项目工作区当前不可用，请切换其他工作区或重试。',
    errConflict: '这条记忆刚刚在对话或其他页面被更新，请刷新核对最新内容后再操作。',
    errLearningPaused: '该维度当前处于暂停学习状态，请先在 Router 对话中恢复该维度记忆。',
    errOffline: '无法连接 dsh-superagent 服务，请确认服务正在运行后重试。',
    errGeneric: '操作未能完成（{detail}）',
    dismissNotice: '关闭提示',
  },
  en: {
    back: 'Back to board',
    title: 'Profile & Memory',
    refresh: 'Refresh',
    refreshing: 'Syncing…',
    scopeTabAria: 'Memory scope tabs',
    scopePersonal: 'Personal Profile',
    scopeProject: 'Current Project',
    scopeAll: 'All Scopes',
    badgePersonal: 'Personal',
    badgeProject: 'Project',
    statEffective: 'Active',
    statCandidate: 'Candidates',
    statPaused: 'Paused dims',
    descPersonal:
      'Cross-repository personal background and default working preferences. Project-specific rules for the same condition take precedence.',
    descProject:
      'Repository-scoped rules and conventions for the active workspace, isolated from explicit preferences in other projects.',
    descProjectMissing:
      'No project workspace selected. Pick a registered workspace in the header to inspect or manage repository memories.',
    descAll:
      'Side-by-side ledger of cross-project personal profile and current project overrides with traceable session grounds.',
    noProjectBadge: 'No workspace selected',
    searchPlaceholder: 'Search remembered rules, conditions, dimensions, or message excerpts…',
    clearSearch: 'Clear search',
    filterAllDims: 'All dimensions',
    basisAll: 'All states',
    basisEffective: 'Active',
    basisExplicit: 'Explicit',
    basisInferred: 'Inferred',
    basisCandidate: 'Candidate',
    basisInactive: 'Overridden / Paused',
    pausedBannerTitle: 'Automatic learning is paused for: ',
    pausedBannerHint:
      'Preferences in paused dimensions are neither recalled nor newly learned. Ask in Router chat whenever you want to resume.',
    conditionDefault: 'Default',
    conditionWhen: 'When: {cond}',
    stateExplicit: 'Explicit',
    stateInferred: 'Inferred',
    stateCandidate: 'Candidate',
    statePaused: 'Learning paused',
    statusEffective: 'Active',
    statusCandidateHint: 'Not yet applied · needs multi-day corroboration or confirmation',
    statusOverridden: 'Overridden in this project',
    statusGated: 'Inactive while dimension is paused',
    overriddenByProject: 'Superseded in this project by: "{value}"',
    jumpToProjectRule: 'View project rule',
    overridesPersonal: 'Overrides your personal default ("{value}")',
    pausedCardCopy:
      'Learning and recall for this dimension were paused at your request. Ask in Router chat to resume "{dim}" memory.',
    sourceManual: 'Set in panel',
    sourceWorker: 'Executor Session',
    sourceRouter: 'Router Chat',
    manualOnlyNote: 'Directly saved or corrected in Profile & Memory',
    sourcesCount: '{count} grounds',
    inspectEvidence: 'View grounds ({count})',
    hideEvidence: 'Hide grounds ({count})',
    actionCorrect: 'Correct',
    actionConfirmOrEdit: 'Confirm / Edit',
    actionForget: 'Forget',
    editorLabelCorrect: 'Correct remembered statement (saved as an explicit preference)',
    editorLabelInferred: 'Confirm or refine this inferred default (locks as an explicit preference)',
    editorLabelCandidate: 'Confirm or refine this candidate observation (promotes to active explicit rule)',
    editorPlaceholder: 'Write a clear, concise preference or convention (up to 320 chars)…',
    editorShortcut: 'Ctrl/⌘ + Enter to save · Esc to cancel',
    saveCorrection: 'Save rule',
    lockInferredBtn: 'Lock as explicit',
    confirmCandidateBtn: 'Confirm as rule',
    saving: 'Saving…',
    cancel: 'Cancel',
    reloadLatest: 'Review latest',
    staleEditChanged:
      'Updated remotely ("{latest}"). This draft remains pinned to the version you reviewed and will not silently overwrite newer changes; cancel first to edit the latest version.',
    staleEditRemoved:
      'This memory was removed remotely. Your draft remains pinned to the version you reviewed; copy your text if needed, then cancel.',
    staleForgetChanged:
      'Updated remotely ("{latest}"). Confirming still checks the earlier version you reviewed so newer content will not be silently deleted; click "Keep" first to review the latest version.',
    staleForgetRemoved: 'This memory was already removed remotely. Click "Keep" to dismiss.',
    sensitiveError: 'Do not store API keys, tokens, passwords, or private keys in memory.',
    tooLongError: 'Keep memory statements within 320 characters.',
    emptyValueError: 'Enter a concise statement before saving.',
    forgetTitlePersonal: 'Forget this personal memory?',
    forgetBodyPersonal:
      'Superagent will stop applying it across projects and set a cutoff so earlier conversations do not re-infer it.',
    forgetTitleProject: 'Forget this memory in the current project?',
    forgetBodyProject:
      'Superagent will stop applying it in this repository (without falling back to a personal default here) and suppress re-inference from past messages.',
    confirmForget: 'Forget memory',
    forgetting: 'Forgetting…',
    keepMemory: 'Keep',
    evidenceHeading: 'Provenance & conversation grounds',
    openSession: 'Open chat',
    openingSession: 'Opening…',
    quoteAssistantLabel: 'Preceding assistant prompt / options',
    quoteUserLabel: 'Your original message',
    loadingEvidence: 'Loading conversation excerpt…',
    evidenceUnavailable:
      'Original message excerpt is unavailable (session transcript may have been pruned); you can still try opening the session.',
    retryEvidence: 'Retry',
    savedToast: 'Memory updated and saved as an explicit preference.',
    forgottenToast: 'Memory forgotten.',
    loadingPanel: 'Loading profile & memory…',
    emptyPersonalTitle: 'No personal profile memories yet',
    emptyPersonalDesc:
      'Tell Superagent your standing collaboration preferences in chat, or let consistent multi-day choices accumulate. Every item will appear here with traceable grounds.',
    emptyProjectTitle: 'No project-specific memories yet',
    emptyProjectDesc:
      'Repository conventions, project-scoped overrides, and candidate observations from Router or Executor sessions will appear here for review.',
    switchToProjectCta: 'View {count} memories in Current Project →',
    switchToPersonalCta: 'View {count} memories in Personal Profile →',
    emptyNoWorkspaceTitle: 'Select a project workspace first',
    emptyNoWorkspaceDesc:
      'Choose a registered workspace from the picker above to inspect repository memories, or switch to Personal Profile for cross-project rules.',
    emptyFilteredTitle: 'No memories match your current filters',
    emptyFilteredDesc: 'Try clearing the search query or resetting the dimension and state filters.',
    resetFilters: 'Reset filters',
    errForbiddenTitle: 'Shared Web memory is not configured',
    errForbiddenDesc:
      'Set localMemoryOwner on a private single-user Web profile to view and manage shared memories from the browser.',
    errWorkspaceMissing: 'The selected project workspace is unavailable. Choose another workspace or retry.',
    errConflict: 'This memory changed in another session or tab. Reload to inspect the latest version before editing.',
    errLearningPaused: 'Learning is paused for this dimension. Resume it in Router chat first.',
    errOffline: 'Cannot reach the dsh-superagent service. Check that it is running and retry.',
    errGeneric: 'Action failed ({detail})',
    dismissNotice: 'Dismiss notice',
  },
} as const

function entryKey(entry: Pick<MemoryEntry, 'scope' | 'dimension' | 'condition'>): string {
  return `${entry.scope}::${entry.dimension}::${entry.condition}`
}

function evidenceKey(session: string, message: string): string {
  return `${session}::${message}`
}

function classifySource(session: string): SourceKind {
  if (session.startsWith('memory-panel:')) return 'manual'
  if (session.startsWith('worker-')) return 'worker'
  return 'router'
}

function shortSessionId(session: string): string {
  if (session.startsWith('worker-')) return session.length > 20 ? `${session.slice(0, 18)}…` : session
  return session.length > 16 ? `${session.slice(0, 8)}…${session.slice(-4)}` : session
}

function dimensionInfo(dimension: string, lang: Lang): { icon: IconName; title: string; desc: string } {
  const known = DIMENSIONS[dimension]
  if (known) return { icon: known.icon, title: known.title[lang], desc: known.desc[lang] }
  const pretty = dimension.replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())
  return { icon: 'memory', title: pretty, desc: '' }
}

function formatMemoryError(error: unknown, lang: Lang): { message: string; status?: number } {
  const copy = COPY[lang]
  if (error instanceof MemoryApiError) {
    if (error.status === 403) return { message: copy.errForbiddenDesc, status: 403 }
    if (error.status === 404) return { message: copy.errWorkspaceMissing, status: 404 }
    if (error.status === 409) return { message: copy.errConflict, status: 409 }
    if (/credentials/i.test(error.message)) return { message: copy.sensitiveError, status: error.status }
    if (/paused/i.test(error.message)) return { message: copy.errLearningPaused, status: error.status }
    if (lang === 'en' && error.message) return { message: error.message, status: error.status }
    return { message: copy.errGeneric.replace('{detail}', error.message), status: error.status }
  }
  if (error instanceof TypeError) return { message: copy.errOffline }
  const detail = error instanceof Error ? error.message : String(error)
  return { message: detail || copy.errOffline }
}

export function MemoryPanel({
  workspaceId,
  language,
  initialScope,
  workspacePicker,
  onBack,
  openSession,
}: MemoryPanelProps) {
  const lang: Lang = language === 'en' ? 'en' : 'zh'
  const copy = COPY[lang]
  const searchInputId = useId()

  const [scopeView, setScopeView] = useState<ScopeView>(() => initialScope ?? 'personal')
  useEffect(() => {
    if (initialScope) setScopeView(initialScope)
  }, [initialScope])

  const [projectPath, setProjectPath] = useState<string | null>(null)
  const [entries, setEntries] = useState<MemoryEntry[]>([])
  const [loading, setLoading] = useState<boolean>(true)
  const [refreshing, setRefreshing] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<{ message: string; status?: number } | null>(null)

  const [query, setQuery] = useState<string>('')
  const [dimFilter, setDimFilter] = useState<string>('all')
  const [basisFilter, setBasisFilter] = useState<BasisFilter>('all')

  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({})
  const [evidenceMap, setEvidenceMap] = useState<Record<string, EvidenceState>>({})
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null)

  const [editingTarget, setEditingTarget] = useState<PendingOperation | null>(null)
  const [draftValue, setDraftValue] = useState<string>('')
  const [editError, setEditError] = useState<{ message: string; conflict?: boolean } | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)

  const [forgetTarget, setForgetTarget] = useState<PendingOperation | null>(null)
  const [forgettingId, setForgettingId] = useState<string | null>(null)
  const [forgetError, setForgetError] = useState<{ message: string; conflict?: boolean } | null>(null)

  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const [notice, setNotice] = useState<NoticeState | null>(null)

  const prevWorkspaceRef = useRef<string | null>(workspaceId)
  useEffect(() => {
    if (prevWorkspaceRef.current !== workspaceId) {
      prevWorkspaceRef.current = workspaceId
      setEditingTarget(null)
      setDraftValue('')
      setEditError(null)
      setForgetTarget(null)
      setForgetError(null)
    }
  }, [workspaceId])

  const listAbortRef = useRef<AbortController | null>(null)
  const evidenceAbortsRef = useRef<Map<string, AbortController>>(new Map())
  const evidenceMapRef = useRef<Record<string, EvidenceState>>({})
  evidenceMapRef.current = evidenceMap
  const langRef = useRef<Lang>(lang)
  langRef.current = lang
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map())

  const abortAllEvidence = useCallback(() => {
    for (const controller of evidenceAbortsRef.current.values()) controller.abort()
    evidenceAbortsRef.current.clear()
  }, [])

  const reload = useCallback(
    async (silent = false) => {
      listAbortRef.current?.abort()
      const controller = new AbortController()
      listAbortRef.current = controller
      if (silent) setRefreshing(true)
      else setLoading(true)
      setLoadError(null)
      try {
        const snapshot = await loadMemories(workspaceId, controller.signal)
        if (controller.signal.aborted) return
        setProjectPath(snapshot.project)
        setEntries(snapshot.entries)
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
        setLoadError(formatMemoryError(error, langRef.current))
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    setEvidenceMap({})
    abortAllEvidence()
    void reload(false)
    return () => {
      listAbortRef.current?.abort()
      abortAllEvidence()
    }
  }, [reload, abortAllEvidence])

  useEffect(() => {
    if (!highlightedId) return
    const timer = setTimeout(() => setHighlightedId(null), 2200)
    return () => clearTimeout(timer)
  }, [highlightedId])

  const fetchSourceEvidence = useCallback(
    async (session: string, message: string, force = false) => {
      if (classifySource(session) === 'manual') return
      const key = evidenceKey(session, message)
      if (!force) {
        if (evidenceAbortsRef.current.has(key)) return
        const existing = evidenceMapRef.current[key]
        if (
          existing &&
          (existing.status === 'loading' ||
            existing.status === 'ready' ||
            existing.status === 'unavailable')
        ) {
          return
        }
      }
      evidenceAbortsRef.current.get(key)?.abort()
      const controller = new AbortController()
      evidenceAbortsRef.current.set(key, controller)
      setEvidenceMap((prev) => ({
        ...prev,
        [key]: { status: 'loading', excerpt: '', options: '' },
      }))
      try {
        const data = await loadEvidence(workspaceId, session, message, controller.signal)
        if (controller.signal.aborted) return
        const hasContent = Boolean(data.excerpt.trim() || data.options.trim())
        setEvidenceMap((prev) => ({
          ...prev,
          [key]: {
            status: hasContent ? 'ready' : 'unavailable',
            excerpt: data.excerpt.trim(),
            options: data.options.trim(),
          },
        }))
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return
        if (error instanceof MemoryApiError && error.status === 404) {
          setEvidenceMap((prev) => ({
            ...prev,
            [key]: { status: 'unavailable', excerpt: '', options: '' },
          }))
          return
        }
        const formatted = formatMemoryError(error, langRef.current)
        setEvidenceMap((prev) => ({
          ...prev,
          [key]: { status: 'error', excerpt: '', options: '', error: formatted.message },
        }))
      } finally {
        if (evidenceAbortsRef.current.get(key) === controller) {
          evidenceAbortsRef.current.delete(key)
        }
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    for (const entry of entries) {
      if (!expandedCards[entryKey(entry)]) continue
      for (const source of entry.sources) {
        if (classifySource(source.session) !== 'manual') {
          void fetchSourceEvidence(source.session, source.message)
        }
      }
    }
  }, [entries, expandedCards, fetchSourceEvidence])

  const toggleEvidence = useCallback(
    (entry: MemoryEntry) => {
      const id = entryKey(entry)
      const nextOpen = !expandedCards[id]
      setExpandedCards((prev) => ({ ...prev, [id]: nextOpen }))
      if (nextOpen) {
        for (const source of entry.sources) {
          if (classifySource(source.session) !== 'manual') {
            void fetchSourceEvidence(source.session, source.message)
          }
        }
      }
    },
    [expandedCards, fetchSourceEvidence],
  )

  const handleOpenSession = useCallback(
    async (sessionId: string) => {
      if (openingSessionId) return
      setOpeningSessionId(sessionId)
      setNotice(null)
      try {
        await openSession(sessionId)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        setNotice({ tone: 'error', text: detail })
      } finally {
        setOpeningSessionId((curr) => (curr === sessionId ? null : curr))
      }
    },
    [openSession, openingSessionId],
  )

  const startEditing = useCallback((entry: MemoryEntry) => {
    setForgetTarget(null)
    setForgetError(null)
    setEditError(null)
    setEditingTarget({ id: entryKey(entry), reviewed: entry })
    setDraftValue(entry.value)
  }, [])

  const cancelEditing = useCallback(() => {
    setEditingTarget(null)
    setDraftValue('')
    setEditError(null)
  }, [])

  const submitCorrection = useCallback(async () => {
    if (!editingTarget) return
    const targetEntry = editingTarget.reviewed
    const trimmed = draftValue.trim()
    if (!trimmed) {
      setEditError({ message: copy.emptyValueError })
      return
    }
    if (trimmed.length > MAX_VALUE_LENGTH) {
      setEditError({ message: copy.tooLongError })
      return
    }
    if (SENSITIVE_PATTERN.test(trimmed)) {
      setEditError({ message: copy.sensitiveError })
      return
    }
    const id = editingTarget.id
    setSavingId(id)
    setEditError(null)
    try {
      await changeMemory(workspaceId, targetEntry, 'correct', trimmed)
      setEditingTarget(null)
      setDraftValue('')
      setNotice({ tone: 'success', text: copy.savedToast })
      await reload(true)
    } catch (error) {
      const formatted = formatMemoryError(error, langRef.current)
      setEditError({ message: formatted.message, conflict: formatted.status === 409 })
    } finally {
      setSavingId(null)
    }
  }, [editingTarget, draftValue, copy, workspaceId, reload])

  const startForget = useCallback((entry: MemoryEntry) => {
    setEditingTarget(null)
    setDraftValue('')
    setEditError(null)
    setForgetError(null)
    setForgetTarget({ id: entryKey(entry), reviewed: entry })
  }, [])

  const cancelForget = useCallback(() => {
    setForgetTarget(null)
    setForgetError(null)
  }, [])

  const confirmForget = useCallback(async () => {
    if (!forgetTarget) return
    const targetEntry = forgetTarget.reviewed
    const id = forgetTarget.id
    setForgettingId(id)
    setForgetError(null)
    try {
      await changeMemory(workspaceId, targetEntry, 'forget')
      setForgetTarget(null)
      setNotice({ tone: 'info', text: copy.forgottenToast })
      await reload(true)
    } catch (error) {
      const formatted = formatMemoryError(error, langRef.current)
      setForgetError({ message: formatted.message, conflict: formatted.status === 409 })
    } finally {
      setForgettingId(null)
    }
  }, [forgetTarget, workspaceId, copy.forgottenToast, reload])

  const liveEntryMap = useMemo(() => {
    const map = new Map<string, MemoryEntry>()
    for (const item of entries) map.set(entryKey(item), item)
    return map
  }, [entries])

  const entriesWithPending = useMemo(() => {
    const activePending = editingTarget?.reviewed ?? forgetTarget?.reviewed
    if (!activePending) return entries
    if (liveEntryMap.has(entryKey(activePending))) return entries
    return [...entries, activePending]
  }, [entries, editingTarget, forgetTarget, liveEntryMap])

  // Cross-scope lookup maps for showing override relationships between Personal & Project
  const { projectOverrideMap, personalFallbackMap } = useMemo(() => {
    const projectMap = new Map<string, MemoryEntry>()
    const personalMap = new Map<string, MemoryEntry>()
    for (const item of entries) {
      if (item.basis === 'paused' || item.basis === 'candidate') continue
      const slotKey = `${item.dimension}::${item.condition}`
      if (item.scope === 'project') projectMap.set(slotKey, item)
      else personalMap.set(slotKey, item)
    }
    return { projectOverrideMap: projectMap, personalFallbackMap: personalMap }
  }, [entries])

  const jumpToEntry = useCallback((target: MemoryEntry) => {
    const id = entryKey(target)
    setScopeView(target.scope)
    setDimFilter('all')
    setBasisFilter('all')
    setQuery('')
    setHighlightedId(id)
    requestAnimationFrame(() => {
      cardRefs.current.get(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [])

  // Counts for scope tabs
  const counts = useMemo(() => {
    let personal = 0
    let project = 0
    for (const item of entries) {
      if (item.scope === 'personal') personal++
      else project++
    }
    return { personal, project, all: entries.length }
  }, [entries])

  // Entries scoped to the active tab (retaining any active pending target in its scope)
  const scopedEntries = useMemo(
    () =>
      scopeView === 'all'
        ? entriesWithPending
        : entriesWithPending.filter((item) => item.scope === scopeView),
    [entriesWithPending, scopeView],
  )

  // Summary metrics within the active scope
  const scopeStats = useMemo(() => {
    let effective = 0
    let candidate = 0
    const pausedDims: string[] = []
    for (const item of entries) {
      if (scopeView !== 'all' && item.scope !== scopeView) continue
      if (item.effective) effective++
      if (item.basis === 'candidate') candidate++
      if (item.basis === 'paused') {
        const label = dimensionInfo(item.dimension, lang).title
        if (!pausedDims.includes(label)) pausedDims.push(label)
      }
    }
    return { effective, candidate, pausedDims }
  }, [entries, scopeView, lang])

  // Dimension counts in the active scope (for filter chips)
  const dimensionChips = useMemo(() => {
    const tally = new Map<string, number>()
    for (const item of scopedEntries) {
      tally.set(item.dimension, (tally.get(item.dimension) ?? 0) + 1)
    }
    const keys = [
      ...DIMENSION_ORDER.filter((d) => tally.has(d) || (scopeView !== 'personal' || d !== 'project_experience')),
      ...[...tally.keys()].filter((d) => !DIMENSION_ORDER.includes(d as (typeof DIMENSION_ORDER)[number])),
    ]
    return keys.map((key) => ({
      key,
      label: dimensionInfo(key, lang).title,
      count: tally.get(key) ?? 0,
    }))
  }, [scopedEntries, scopeView, lang])

  // Search + facet filtering (never hiding an active pending edit/forget card in its scope)
  const filteredEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    const pendingId = editingTarget?.id ?? forgetTarget?.id ?? null
    return scopedEntries.filter((item) => {
      if (pendingId && entryKey(item) === pendingId) return true
      if (dimFilter !== 'all' && item.dimension !== dimFilter) return false
      if (basisFilter === 'effective' && !item.effective) return false
      if (basisFilter === 'explicit' && item.basis !== 'explicit') return false
      if (basisFilter === 'inferred' && item.basis !== 'inferred') return false
      if (basisFilter === 'candidate' && item.basis !== 'candidate') return false
      if (basisFilter === 'inactive' && (item.effective || item.basis === 'candidate')) return false

      if (!normalizedQuery) return true
      const dim = dimensionInfo(item.dimension, lang)
      const haystackParts = [
        item.value,
        item.condition === 'default' ? copy.conditionDefault : item.condition,
        dim.title,
        item.dimension,
        item.basis,
        ...item.sources.map((s) => s.day),
      ]
      for (const source of item.sources) {
        const loaded = evidenceMap[evidenceKey(source.session, source.message)]
        if (loaded?.excerpt) haystackParts.push(loaded.excerpt)
        if (loaded?.options) haystackParts.push(loaded.options)
      }
      return haystackParts.some((part) => part.toLowerCase().includes(normalizedQuery))
    })
  }, [
    scopedEntries,
    editingTarget,
    forgetTarget,
    dimFilter,
    basisFilter,
    query,
    lang,
    copy.conditionDefault,
    evidenceMap,
  ])

  // Group filtered entries by dimension in canonical order
  const groupedSections = useMemo(() => {
    const buckets = new Map<string, MemoryEntry[]>()
    for (const item of filteredEntries) {
      const list = buckets.get(item.dimension)
      if (list) list.push(item)
      else buckets.set(item.dimension, [item])
    }
    const orderedKeys = [
      ...DIMENSION_ORDER.filter((d) => buckets.has(d)),
      ...[...buckets.keys()].filter((d) => !DIMENSION_ORDER.includes(d as (typeof DIMENSION_ORDER)[number])),
    ]
    return orderedKeys.map((dimension) => {
      const items = [...(buckets.get(dimension) ?? [])].sort((a, b) => {
        // Put paused gate last, default condition first, then active before inactive
        if ((a.basis === 'paused') !== (b.basis === 'paused')) return a.basis === 'paused' ? 1 : -1
        if ((a.condition === 'default') !== (b.condition === 'default')) return a.condition === 'default' ? -1 : 1
        if (a.effective !== b.effective) return a.effective ? -1 : 1
        if (a.scope !== b.scope) return a.scope === 'project' ? -1 : 1
        return a.condition.localeCompare(b.condition)
      })
      return {
        dimension,
        meta: dimensionInfo(dimension, lang),
        items,
      }
    })
  }, [filteredEntries, lang])

  const hasActiveFilters = Boolean(query.trim() || dimFilter !== 'all' || basisFilter !== 'all')
  const resetFilters = useCallback(() => {
    setQuery('')
    setDimFilter('all')
    setBasisFilter('all')
  }, [])

  const onScopeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const order: readonly ScopeView[] = ['personal', 'project', 'all']
    const index = order.indexOf(scopeView)
    const next =
      event.key === 'ArrowRight'
        ? order[(index + 1) % order.length]!
        : order[(index - 1 + order.length) % order.length]!
    setScopeView(next)
  }

  const guideDimensions = useMemo(
    () =>
      DIMENSION_ORDER.filter((key) => {
        const meta = DIMENSIONS[key]
        if (!meta) return false
        if (scopeView === 'personal') return meta.scopes.includes('personal')
        return true
      }),
    [scopeView],
  )

  return (
    <div className="mp-root" data-scope={scopeView}>
      <style>{STYLES}</style>

      {/* Top Sticky Bar */}
      <header className="mp-topbar">
        <div className="mp-topbar-left">
          <button type="button" className="mp-back-btn" onClick={onBack}>
            <Icon name="chevron-left" size={15} />
            <span>{copy.back}</span>
          </button>
          <span className="mp-topbar-divider" aria-hidden="true" />
          <div className="mp-brand-heading">
            <span className="mp-brand-glyph" aria-hidden="true">
              <Icon name="memory" size={15} />
            </span>
            <h1 className="mp-title">{copy.title}</h1>
          </div>
        </div>

        <div className="mp-topbar-right">
          {workspacePicker}
          <button
            type="button"
            className={refreshing || loading ? 'mp-refresh-btn mp-spin' : 'mp-refresh-btn'}
            disabled={loading || refreshing}
            onClick={() => {
              void reload(true)
            }}
          >
            <Icon name="refresh" size={14} />
            <span>{refreshing ? copy.refreshing : copy.refresh}</span>
          </button>
        </div>
      </header>

      <main className="mp-container">
        {/* Dismissible Action / Navigation Feedback Notice */}
        {notice && (
          <div
            className="mp-notice"
            data-tone={notice.tone}
            role={notice.tone === 'error' ? 'alert' : 'status'}
          >
            <div className="mp-notice-main">
              <Icon
                name={notice.tone === 'error' ? 'alert' : notice.tone === 'success' ? 'check' : 'memory'}
                size={15}
              />
              <span>{notice.text}</span>
            </div>
            <button
              type="button"
              className="mp-notice-close"
              aria-label={copy.dismissNotice}
              onClick={() => setNotice(null)}
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        {/* Scope Switcher & Context Overview */}
        <section className="mp-overview" aria-label={copy.title}>
          <div className="mp-overview-top">
            <div
              className="mp-scope-tabs"
              role="tablist"
              aria-label={copy.scopeTabAria}
              onKeyDown={onScopeKeyDown}
            >
              <button
                type="button"
                role="tab"
                className="mp-scope-tab"
                aria-selected={scopeView === 'personal'}
                tabIndex={scopeView === 'personal' ? 0 : -1}
                onClick={() => setScopeView('personal')}
              >
                <Icon name="spark" size={14} />
                <span>{copy.scopePersonal}</span>
                <span className="mp-tab-count">{counts.personal}</span>
              </button>
              <button
                type="button"
                role="tab"
                className="mp-scope-tab"
                aria-selected={scopeView === 'project'}
                tabIndex={scopeView === 'project' ? 0 : -1}
                onClick={() => setScopeView('project')}
              >
                <Icon name="folder" size={14} />
                <span>{copy.scopeProject}</span>
                <span className="mp-tab-count">{counts.project}</span>
              </button>
              <button
                type="button"
                role="tab"
                className="mp-scope-tab"
                aria-selected={scopeView === 'all'}
                tabIndex={scopeView === 'all' ? 0 : -1}
                onClick={() => setScopeView('all')}
              >
                <Icon name="memory" size={14} />
                <span>{copy.scopeAll}</span>
                <span className="mp-tab-count">{counts.all}</span>
              </button>
            </div>

            {!loading && !loadError && (
              <div className="mp-stats-row">
                <span className="mp-stat-pill">
                  <span className="mp-stat-dot" aria-hidden="true" />
                  <span>{copy.statEffective}</span>
                  <strong>{scopeStats.effective}</strong>
                </span>
                {scopeStats.candidate > 0 && (
                  <span className="mp-stat-pill">
                    <span className="mp-stat-dot" data-kind="candidate" aria-hidden="true" />
                    <span>{copy.statCandidate}</span>
                    <strong>{scopeStats.candidate}</strong>
                  </span>
                )}
                {scopeStats.pausedDims.length > 0 && (
                  <span className="mp-stat-pill">
                    <span className="mp-stat-dot" data-kind="paused" aria-hidden="true" />
                    <span>{copy.statPaused}</span>
                    <strong>{scopeStats.pausedDims.length}</strong>
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="mp-overview-foot">
            <p className="mp-scope-desc">
              {scopeView === 'personal'
                ? copy.descPersonal
                : scopeView === 'project'
                  ? workspaceId && projectPath
                    ? copy.descProject
                    : copy.descProjectMissing
                  : copy.descAll}
            </p>
            {(scopeView === 'project' || scopeView === 'all') && (
              <span className="mp-project-badge" title={projectPath ?? undefined}>
                <Icon name="folder" size={13} />
                <span>{projectPath ?? copy.noProjectBadge}</span>
              </span>
            )}
          </div>
        </section>

        {/* Loading / Top-Level Error / Content */}
        {loading ? (
          <div className="mp-state-card" role="status">
            <span className="mp-state-icon mp-spin" aria-hidden="true">
              <Icon name="refresh" size={18} />
            </span>
            <p className="mp-state-title">{copy.loadingPanel}</p>
          </div>
        ) : loadError ? (
          <div className="mp-state-card" role="alert">
            <span className="mp-state-icon" data-tone="error" aria-hidden="true">
              <Icon name={loadError.status === 403 ? 'shield' : 'alert'} size={19} />
            </span>
            <h2 className="mp-state-title">
              {loadError.status === 403 ? copy.errForbiddenTitle : copy.title}
            </h2>
            <p className="mp-state-desc">{loadError.message}</p>
            <button
              type="button"
              className="mp-btn"
              onClick={() => {
                void reload(false)
              }}
            >
              <Icon name="refresh" size={14} />
              <span>{copy.refresh}</span>
            </button>
          </div>
        ) : (
          <>
            {/* Learning Paused Callout */}
            {scopeStats.pausedDims.length > 0 && (
              <div className="mp-paused-banner" role="status">
                <span className="mp-paused-icon" aria-hidden="true">
                  <Icon name="stop" size={16} />
                </span>
                <div className="mp-paused-text">
                  <span>
                    <strong>{copy.pausedBannerTitle}</strong>
                    {scopeStats.pausedDims.join(lang === 'zh' ? '、' : ', ')}
                  </span>
                  <span>{copy.pausedBannerHint}</span>
                </div>
              </div>
            )}

            {/* Search & Facet Filter Toolbar (shown whenever scope has memories or active filters) */}
            {(scopedEntries.length > 0 || hasActiveFilters) && (
              <div className="mp-toolbar">
                <div className="mp-toolbar-row">
                  <div className="mp-search-box">
                    <span className="mp-search-icon" aria-hidden="true">
                      <Icon name="search" size={14} />
                    </span>
                    <input
                      id={searchInputId}
                      type="search"
                      className="mp-search-input"
                      value={query}
                      placeholder={copy.searchPlaceholder}
                      aria-label={copy.searchPlaceholder}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    {query && (
                      <button
                        type="button"
                        className="mp-search-clear"
                        aria-label={copy.clearSearch}
                        onClick={() => setQuery('')}
                      >
                        <Icon name="close" size={12} />
                      </button>
                    )}
                  </div>

                  <div className="mp-basis-pills">
                    {(
                      [
                        ['all', copy.basisAll],
                        ['effective', copy.basisEffective],
                        ['explicit', copy.basisExplicit],
                        ['inferred', copy.basisInferred],
                        ['candidate', copy.basisCandidate],
                        ['inactive', copy.basisInactive],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className="mp-chip"
                        aria-pressed={basisFilter === key}
                        onClick={() => setBasisFilter(key)}
                      >
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mp-dim-pills">
                  <button
                    type="button"
                    className="mp-chip"
                    aria-pressed={dimFilter === 'all'}
                    onClick={() => setDimFilter('all')}
                  >
                    <span>{copy.filterAllDims}</span>
                    <span className="mp-chip-num">{scopedEntries.length}</span>
                  </button>
                  {dimensionChips.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      className="mp-chip"
                      aria-pressed={dimFilter === chip.key}
                      onClick={() => setDimFilter(dimFilter === chip.key ? 'all' : chip.key)}
                    >
                      <span>{chip.label}</span>
                      <span className="mp-chip-num">{chip.count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Main Ledger Content or Empty State */}
            {groupedSections.length === 0 ? (
              hasActiveFilters ? (
                <div className="mp-state-card">
                  <span className="mp-state-icon" aria-hidden="true">
                    <Icon name="filter" size={18} />
                  </span>
                  <h2 className="mp-state-title">{copy.emptyFilteredTitle}</h2>
                  <p className="mp-state-desc">{copy.emptyFilteredDesc}</p>
                  <button type="button" className="mp-btn" onClick={resetFilters}>
                    <span>{copy.resetFilters}</span>
                  </button>
                </div>
              ) : scopeView === 'project' && (!workspaceId || !projectPath) ? (
                <div className="mp-state-card">
                  <span className="mp-state-icon" aria-hidden="true">
                    <Icon name="folder" size={19} />
                  </span>
                  <h2 className="mp-state-title">{copy.emptyNoWorkspaceTitle}</h2>
                  <p className="mp-state-desc">{copy.emptyNoWorkspaceDesc}</p>
                </div>
              ) : (
                <div className="mp-state-card">
                  <span className="mp-state-icon" aria-hidden="true">
                    <Icon name="memory" size={19} />
                  </span>
                  <h2 className="mp-state-title">
                    {scopeView === 'project' ? copy.emptyProjectTitle : copy.emptyPersonalTitle}
                  </h2>
                  <p className="mp-state-desc">
                    {scopeView === 'project' ? copy.emptyProjectDesc : copy.emptyPersonalDesc}
                  </p>
                  {scopeView === 'personal' && counts.project > 0 && (
                    <button
                      type="button"
                      className="mp-btn"
                      onClick={() => setScopeView('project')}
                    >
                      <Icon name="folder" size={14} />
                      <span>
                        {copy.switchToProjectCta.replace('{count}', String(counts.project))}
                      </span>
                    </button>
                  )}
                  {scopeView === 'project' && counts.personal > 0 && (
                    <button
                      type="button"
                      className="mp-btn"
                      onClick={() => setScopeView('personal')}
                    >
                      <Icon name="spark" size={14} />
                      <span>
                        {copy.switchToPersonalCta.replace('{count}', String(counts.personal))}
                      </span>
                    </button>
                  )}
                  <div className="mp-guide-grid">
                    {guideDimensions.map((dimKey) => {
                      const info = dimensionInfo(dimKey, lang)
                      return (
                        <div key={dimKey} className="mp-guide-item">
                          <div className="mp-guide-item-title">
                            <Icon name={info.icon} size={14} />
                            <span>{info.title}</span>
                          </div>
                          <p className="mp-guide-item-desc">{info.desc}</p>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            ) : (
              <div className="mp-sections">
                {groupedSections.map((section) => (
                  <section key={section.dimension} className="mp-section">
                    <div className="mp-section-head">
                      <div className="mp-section-title-wrap">
                        <span className="mp-section-icon" aria-hidden="true">
                          <Icon name={section.meta.icon} size={14} />
                        </span>
                        <h2 className="mp-section-title">{section.meta.title}</h2>
                      </div>
                      {section.meta.desc && <p className="mp-section-sub">{section.meta.desc}</p>}
                    </div>

                    <div className="mp-cards">
                      {section.items.map((entry) => {
                        const id = entryKey(entry)
                        const activeEdit = editingTarget?.id === id ? editingTarget : null
                        const activeForget = forgetTarget?.id === id ? forgetTarget : null
                        const isEditing = activeEdit !== null
                        const isConfirmingForget = activeForget !== null
                        const reviewedEntry = activeEdit?.reviewed ?? activeForget?.reviewed ?? entry

                        const liveEntry = liveEntryMap.get(id)
                        const remoteMissing = (isEditing || isConfirmingForget) && !liveEntry
                        const remoteUpdated = Boolean(
                          (isEditing || isConfirmingForget) &&
                            liveEntry &&
                            liveEntry.version !== reviewedEntry.version,
                        )

                        const isPaused = entry.basis === 'paused' && !isEditing && !isConfirmingForget
                        const isCandidate = entry.basis === 'candidate'
                        const isEditable =
                          entry.basis === 'explicit' ||
                          entry.basis === 'inferred' ||
                          entry.basis === 'candidate'
                        const isExpanded = Boolean(expandedCards[id])
                        const evidenceDomId = `mp-ev-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`

                        const slotKey = `${entry.dimension}::${entry.condition}`
                        const overridingProject =
                          entry.scope === 'personal' && !entry.effective
                            ? projectOverrideMap.get(slotKey)
                            : undefined
                        const overriddenPersonal =
                          entry.scope === 'project' && entry.effective
                            ? personalFallbackMap.get(slotKey)
                            : undefined

                        const chatSources = entry.sources.filter(
                          (s) => classifySource(s.session) !== 'manual',
                        )
                        const manualSources = entry.sources.filter(
                          (s) => classifySource(s.session) === 'manual',
                        )
                        const latestDay = entry.sources.at(-1)?.day ?? ''

                        const sourceSummaryKinds = Array.from(
                          new Set(entry.sources.map((s) => classifySource(s.session))),
                        )

                        const trimmedDraft = draftValue.trim()
                        const canSubmitCorrection =
                          savingId !== id &&
                          trimmedDraft.length > 0 &&
                          trimmedDraft.length <= MAX_VALUE_LENGTH &&
                          (reviewedEntry.basis !== 'explicit' ||
                            trimmedDraft !== reviewedEntry.value.trim())

                        return (
                          <article
                            key={id}
                            ref={(node) => {
                              if (node) cardRefs.current.set(id, node)
                              else cardRefs.current.delete(id)
                            }}
                            className="mp-card"
                            data-basis={entry.basis}
                            data-scope={entry.scope}
                            data-muted={(!entry.effective && !isCandidate) || undefined}
                            data-highlighted={highlightedId === id || undefined}
                          >
                            {/* Card Header: Scope, Applicability Condition & Basis/Effective Badges */}
                            <div className="mp-card-head">
                              <div className="mp-card-tags">
                                <span
                                  className="mp-badge"
                                  data-tone={
                                    entry.scope === 'project' ? 'scope-project' : 'scope-personal'
                                  }
                                >
                                  <Icon
                                    name={entry.scope === 'project' ? 'folder' : 'spark'}
                                    size={11}
                                  />
                                  <span>
                                    {entry.scope === 'project'
                                      ? copy.badgeProject
                                      : copy.badgePersonal}
                                  </span>
                                </span>

                                {!isPaused && (
                                  <span
                                    className="mp-badge"
                                    data-tone={
                                      entry.condition === 'default'
                                        ? 'condition-default'
                                        : 'condition'
                                    }
                                    title={
                                      entry.condition === 'default'
                                        ? copy.conditionDefault
                                        : copy.conditionWhen.replace('{cond}', entry.condition)
                                    }
                                  >
                                    <span className="mp-badge-truncate">
                                      {entry.condition === 'default'
                                        ? copy.conditionDefault
                                        : copy.conditionWhen.replace('{cond}', entry.condition)}
                                    </span>
                                  </span>
                                )}
                              </div>

                              <div className="mp-card-status">
                                <span
                                  className="mp-badge"
                                  data-tone={
                                    entry.basis === 'explicit'
                                      ? 'explicit'
                                      : entry.basis === 'inferred'
                                        ? 'inferred'
                                        : entry.basis === 'candidate'
                                          ? 'candidate'
                                          : 'paused'
                                  }
                                >
                                  <span>
                                    {entry.basis === 'explicit'
                                      ? copy.stateExplicit
                                      : entry.basis === 'inferred'
                                        ? copy.stateInferred
                                        : entry.basis === 'candidate'
                                          ? copy.stateCandidate
                                          : copy.statePaused}
                                  </span>
                                </span>

                                {!isPaused &&
                                  (entry.effective ? (
                                    <span className="mp-badge" data-tone="effective">
                                      <Icon name="check" size={11} />
                                      <span>{copy.statusEffective}</span>
                                    </span>
                                  ) : isCandidate ? (
                                    <span className="mp-badge" data-tone="overridden">
                                      <span>{copy.statusCandidateHint}</span>
                                    </span>
                                  ) : (
                                    <span className="mp-badge" data-tone="overridden">
                                      <span>
                                        {overridingProject
                                          ? copy.statusOverridden
                                          : copy.statusGated}
                                      </span>
                                    </span>
                                  ))}
                              </div>
                            </div>

                            {/* Main Body: Value or Paused Note or Inline Editor */}
                            {isPaused ? (
                              <p className="mp-paused-copy">
                                {copy.pausedCardCopy.replace('{dim}', section.meta.title)}
                              </p>
                            ) : isEditing ? (
                              <div
                                className="mp-editor"
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.stopPropagation()
                                    cancelEditing()
                                  } else if (
                                    e.key === 'Enter' &&
                                    (e.metaKey || e.ctrlKey) &&
                                    canSubmitCorrection
                                  ) {
                                    e.preventDefault()
                                    void submitCorrection()
                                  }
                                }}
                              >
                                <div className="mp-editor-label">
                                  <span>
                                    {reviewedEntry.basis === 'candidate'
                                      ? copy.editorLabelCandidate
                                      : reviewedEntry.basis === 'inferred'
                                        ? copy.editorLabelInferred
                                        : copy.editorLabelCorrect}
                                  </span>
                                  <span
                                    className="mp-char-count"
                                    data-over={draftValue.trim().length > MAX_VALUE_LENGTH || undefined}
                                  >
                                    {draftValue.trim().length} / {MAX_VALUE_LENGTH}
                                  </span>
                                </div>

                                {(remoteMissing || remoteUpdated) && (
                                  <div className="mp-stale-notice" role="status">
                                    <Icon name="alert" size={14} />
                                    <span>
                                      {remoteMissing
                                        ? copy.staleEditRemoved
                                        : copy.staleEditChanged.replace(
                                            '{latest}',
                                            liveEntry?.value ?? '',
                                          )}
                                    </span>
                                  </div>
                                )}

                                <textarea
                                  className="mp-textarea"
                                  value={draftValue}
                                  placeholder={copy.editorPlaceholder}
                                  aria-label={
                                    reviewedEntry.basis === 'candidate'
                                      ? copy.editorLabelCandidate
                                      : reviewedEntry.basis === 'inferred'
                                        ? copy.editorLabelInferred
                                        : copy.editorLabelCorrect
                                  }
                                  autoFocus
                                  onChange={(e) => {
                                    setDraftValue(e.target.value)
                                    if (editError) setEditError(null)
                                  }}
                                />

                                {editError && (
                                  <div className="mp-inline-error" role="alert">
                                    <span>{editError.message}</span>
                                    {editError.conflict && (
                                      <button
                                        type="button"
                                        className="mp-btn"
                                        onClick={() => {
                                          cancelEditing()
                                          void reload(true)
                                        }}
                                      >
                                        <Icon name="refresh" size={13} />
                                        <span>{copy.reloadLatest}</span>
                                      </button>
                                    )}
                                  </div>
                                )}

                                <div className="mp-editor-foot">
                                  <span className="mp-editor-hint">{copy.editorShortcut}</span>
                                  <div className="mp-actions">
                                    <button
                                      type="button"
                                      className="mp-btn mp-btn-ghost"
                                      disabled={savingId === id}
                                      onClick={cancelEditing}
                                    >
                                      <span>{copy.cancel}</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="mp-btn mp-btn-primary"
                                      disabled={!canSubmitCorrection}
                                      onClick={() => {
                                        void submitCorrection()
                                      }}
                                    >
                                      <Icon name="check" size={14} />
                                      <span>
                                        {savingId === id
                                          ? copy.saving
                                          : reviewedEntry.basis === 'candidate' &&
                                              trimmedDraft === reviewedEntry.value.trim()
                                            ? copy.confirmCandidateBtn
                                            : reviewedEntry.basis === 'inferred' &&
                                                trimmedDraft === reviewedEntry.value.trim()
                                              ? copy.lockInferredBtn
                                              : copy.saveCorrection}
                                      </span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <p className="mp-value">{entry.value}</p>
                            )}

                            {/* Cross-Scope Override Notice */}
                            {!isPaused && overridingProject && (
                              <div className="mp-override-note">
                                <span>
                                  {copy.overriddenByProject.replace(
                                    '{value}',
                                    overridingProject.value,
                                  )}
                                </span>
                                <button
                                  type="button"
                                  className="mp-link-btn"
                                  onClick={() => jumpToEntry(overridingProject)}
                                >
                                  {copy.jumpToProjectRule} →
                                </button>
                              </div>
                            )}

                            {!isPaused && overriddenPersonal && scopeView !== 'personal' && (
                              <div className="mp-override-note">
                                <span>
                                  {copy.overridesPersonal.replace(
                                    '{value}',
                                    overriddenPersonal.value,
                                  )}
                                </span>
                              </div>
                            )}

                            {/* Inline Forget Confirmation */}
                            {isConfirmingForget && (
                              <div
                                className="mp-forget-box"
                                role="region"
                                aria-label={copy.actionForget}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.stopPropagation()
                                    cancelForget()
                                  }
                                }}
                              >
                                <div className="mp-forget-copy">
                                  <strong>
                                    {reviewedEntry.scope === 'project'
                                      ? copy.forgetTitleProject
                                      : copy.forgetTitlePersonal}
                                  </strong>
                                  <span>
                                    {reviewedEntry.scope === 'project'
                                      ? copy.forgetBodyProject
                                      : copy.forgetBodyPersonal}
                                  </span>
                                  {(remoteMissing || remoteUpdated) && (
                                    <div className="mp-stale-notice" role="status" style={{ marginTop: 8 }}>
                                      <Icon name="alert" size={14} />
                                      <span>
                                        {remoteMissing
                                          ? copy.staleForgetRemoved
                                          : copy.staleForgetChanged.replace(
                                              '{latest}',
                                              liveEntry?.value ?? '',
                                            )}
                                      </span>
                                    </div>
                                  )}
                                  {forgetError && (
                                    <div
                                      className="mp-inline-error"
                                      role="alert"
                                      style={{ marginTop: 8 }}
                                    >
                                      <span>{forgetError.message}</span>
                                      {forgetError.conflict && (
                                        <button
                                          type="button"
                                          className="mp-btn"
                                          onClick={() => {
                                            cancelForget()
                                            void reload(true)
                                          }}
                                        >
                                          <Icon name="refresh" size={13} />
                                          <span>{copy.reloadLatest}</span>
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                                <div className="mp-actions">
                                  <button
                                    type="button"
                                    className="mp-btn"
                                    disabled={forgettingId === id}
                                    onClick={cancelForget}
                                  >
                                    <span>{copy.keepMemory}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="mp-btn mp-btn-danger"
                                    disabled={forgettingId === id}
                                    onClick={() => {
                                      void confirmForget()
                                    }}
                                  >
                                    <span>
                                      {forgettingId === id ? copy.forgetting : copy.confirmForget}
                                    </span>
                                  </button>
                                </div>
                              </div>
                            )}

                            {/* Card Footer: Provenance Summary + Actions */}
                            {(entry.sources.length > 0 || isEditable) && (
                              <div className="mp-card-foot">
                                <div className="mp-provenance">
                                  {sourceSummaryKinds.map((kind) => (
                                    <span key={kind} className="mp-source-pill">
                                      <Icon
                                        name={
                                          kind === 'manual'
                                            ? 'settings'
                                            : kind === 'worker'
                                              ? 'cpu'
                                              : 'message'
                                        }
                                        size={12}
                                      />
                                      <span>
                                        {kind === 'manual'
                                          ? copy.sourceManual
                                          : kind === 'worker'
                                            ? copy.sourceWorker
                                            : copy.sourceRouter}
                                      </span>
                                    </span>
                                  ))}

                                  {latestDay && (
                                    <span className="mp-day-label">
                                      <Icon name="clock" size={12} />
                                      <span>{latestDay}</span>
                                    </span>
                                  )}

                                  {chatSources.length > 0 ? (
                                    <button
                                      type="button"
                                      className="mp-evidence-toggle"
                                      aria-expanded={isExpanded}
                                      aria-controls={evidenceDomId}
                                      onClick={() => toggleEvidence(entry)}
                                    >
                                      <span>
                                        {(isExpanded
                                          ? copy.hideEvidence
                                          : copy.inspectEvidence
                                        ).replace('{count}', String(entry.sources.length))}
                                      </span>
                                      <Icon
                                        name={isExpanded ? 'chevron-up' : 'chevron-down'}
                                        size={12}
                                      />
                                    </button>
                                  ) : manualSources.length > 0 ? (
                                    <span className="mp-day-label">{copy.manualOnlyNote}</span>
                                  ) : null}
                                </div>

                                {isEditable && !isEditing && !isConfirmingForget && (
                                  <div className="mp-actions">
                                    <button
                                      type="button"
                                      className="mp-btn"
                                      onClick={() => startEditing(entry)}
                                    >
                                      <span>
                                        {isCandidate
                                          ? copy.actionConfirmOrEdit
                                          : copy.actionCorrect}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      className="mp-btn mp-btn-danger-ghost"
                                      onClick={() => startForget(entry)}
                                    >
                                      <span>{copy.actionForget}</span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Expanded Conversation Evidence Drawer */}
                            {isExpanded && chatSources.length > 0 && (
                              <div id={evidenceDomId} className="mp-evidence-panel">
                                <div className="mp-evidence-heading">
                                  <span>{copy.evidenceHeading}</span>
                                  <span>
                                    {copy.sourcesCount.replace(
                                      '{count}',
                                      String(entry.sources.length),
                                    )}
                                  </span>
                                </div>

                                <div className="mp-source-list">
                                  {entry.sources.map((source) => {
                                    const kind = classifySource(source.session)
                                    const sKey = evidenceKey(source.session, source.message)
                                    const ev = evidenceMap[sKey]
                                    const isOpening = openingSessionId === source.session

                                    return (
                                      <div key={sKey} className="mp-source-card">
                                        <div className="mp-source-head">
                                          <div className="mp-source-meta">
                                            <span className="mp-source-pill">
                                              <Icon
                                                name={
                                                  kind === 'manual'
                                                    ? 'settings'
                                                    : kind === 'worker'
                                                      ? 'cpu'
                                                      : 'message'
                                                }
                                                size={12}
                                              />
                                              <span>
                                                {kind === 'manual'
                                                  ? copy.sourceManual
                                                  : kind === 'worker'
                                                    ? copy.sourceWorker
                                                    : copy.sourceRouter}
                                              </span>
                                            </span>
                                            {kind !== 'manual' && (
                                              <code className="mp-session-code">
                                                {shortSessionId(source.session)}
                                              </code>
                                            )}
                                            {source.day && (
                                              <span className="mp-day-label">
                                                <Icon name="clock" size={11} />
                                                <span>{source.day}</span>
                                              </span>
                                            )}
                                          </div>

                                          {kind !== 'manual' && (
                                            <button
                                              type="button"
                                              className="mp-open-session-btn"
                                              disabled={isOpening}
                                              onClick={() => {
                                                void handleOpenSession(source.session)
                                              }}
                                            >
                                              <span>
                                                {isOpening
                                                  ? copy.openingSession
                                                  : copy.openSession}
                                              </span>
                                              <Icon name="external" size={12} />
                                            </button>
                                          )}
                                        </div>

                                        {kind === 'manual' ? (
                                          <p className="mp-source-note">{copy.manualOnlyNote}</p>
                                        ) : !ev || ev.status === 'loading' ? (
                                          <p className="mp-source-note">{copy.loadingEvidence}</p>
                                        ) : ev.status === 'error' ? (
                                          <div className="mp-inline-error">
                                            <span>{ev.error}</span>
                                            <button
                                              type="button"
                                              className="mp-btn"
                                              onClick={() => {
                                                void fetchSourceEvidence(
                                                  source.session,
                                                  source.message,
                                                  true,
                                                )
                                              }}
                                            >
                                              <Icon name="refresh" size={12} />
                                              <span>{copy.retryEvidence}</span>
                                            </button>
                                          </div>
                                        ) : ev.status === 'unavailable' ? (
                                          <p className="mp-source-note">
                                            {copy.evidenceUnavailable}
                                          </p>
                                        ) : (
                                          <div className="mp-quote-stack">
                                            {ev.options && (
                                              <blockquote
                                                className="mp-quote"
                                                data-role="assistant"
                                              >
                                                <span className="mp-quote-label">
                                                  {copy.quoteAssistantLabel}
                                                </span>
                                                <p className="mp-quote-text">{ev.options}</p>
                                              </blockquote>
                                            )}
                                            {ev.excerpt && (
                                              <blockquote className="mp-quote" data-role="user">
                                                <span className="mp-quote-label">
                                                  {copy.quoteUserLabel}
                                                </span>
                                                <p className="mp-quote-text">{ev.excerpt}</p>
                                              </blockquote>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                          </article>
                        )
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  )
}
