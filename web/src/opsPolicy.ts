import type {
  AdminNodeDetail, BusinessAction, GithubData, NoticeItem, OpsConfigData, Session,
  SettingEntry, TaskCounts, TaskFilter, TaskItem, TasksData, TokenRow,
} from './types'

const actionName: Record<BusinessAction, string> = {
  'task.policy': '任务策略', 'token.trust': '授予可信权限', 'token.untrust': '取消可信权限',
  'token.revoke': '撤销令牌', 'github.roles': '变更成员角色', 'github.remove': '停用成员',
  'notice.publish': '发布公告', 'notice.schedule': '调度广播', 'notice.revoke': '撤销公告',
  'setting.update': '修改设置', 'tiers.reload': '重载模型分层', 'node.contributor': '节点归属更正',
}

// The current server reports only PM_ALLOW_MAINTENANCE. Do not infer other grants
// from writable, role labels, readable data, or the presence of a POST endpoint.
export function businessRestriction(session: Session, action: BusinessAction): string | undefined {
  if (session.mode === 'demo') return '演示模式仅可演练维护，其他操作只供查看。'
  if (session.mode !== 'live' || session.authenticated !== true || typeof session.csrf !== 'string' ||
      !session.csrf.trim() || session.writable !== true) {
    return '当前会话只读，请在用户站核对身份与权限。'
  }
  const target = action === 'task.policy' ? '对应任务的工作台' : '用户站管理页'
  return `当前仅有维护开关，无法确认「${actionName[action]}」权限。请前往${target}处理。`
}

export function validSegment(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._:@+-]{1,128}$/.test(value) && value !== '.' && !value.includes('..')
}

export function validPriority(n: number) {
  return Number.isInteger(n) && n >= 1 && n <= 100
}

export function validVersion(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

export function editableSetting(key: string, entry?: SettingEntry): entry is SettingEntry & { version: number; value: boolean; startup: boolean } {
  return key === 'planner_can_create_tasks' && !!entry && validVersion(entry.version) &&
    typeof entry.value === 'boolean' && typeof entry.startup === 'boolean' && typeof entry.overridden === 'boolean'
}

export function canReload(tier: OpsConfigData['tier_reload'] | undefined) {
  return tier?.supported === true && tier.status === 'ready' && validVersion(tier.version)
}

export function readRoles(raw: unknown): string[] | null {
  if (typeof raw === 'string') {
    // Search can return a serialized array, the overview already decodes it.
    if (raw.trim().startsWith('[')) {
      try { raw = JSON.parse(raw) } catch { return null }
    } else raw = raw.split(',').map(s => s.trim())
  }
  return Array.isArray(raw) && raw.every(r => typeof r === 'string' && !!r.trim()) && new Set(raw).size === raw.length ? raw : null
}

export function parseRoles(raw: unknown) {
  return readRoles(raw) ?? []
}

export function sameRoles(a: string[], b: string[]) {
  return a.length === b.length && new Set(a).size === a.length && a.every(r => b.includes(r))
}

export function tokenRoles(token: TokenRow) {
  return token.roles?.length ? token.roles : token.role ? [token.role] : []
}

export function activeDynamic(token: TokenRow, now = Date.now() / 1000) {
  return validSegment(token.token_id) && token.source === 'pat' && typeof token.token_hint === 'string' && !!token.token_hint.trim() &&
    token.active === true && token.revoked_at == null && (token.expires_at == null || token.expires_at > now)
}

export const MEMBER_PAGE_SIZE = 20
export const TASK_PAGE_SIZE = 25

export function tasksPath(
  filter: TaskFilter = 'all',
  query = '',
  page = 1,
  opts?: { refresh?: boolean; targetId?: string },
) {
  const params = new URLSearchParams({
    page: String(Math.max(1, page)),
    limit: String(TASK_PAGE_SIZE),
    filter,
  })
  const needle = query.trim()
  if (needle) params.set('q', needle)
  if (opts?.refresh) params.set('refresh', 'true')
  if (opts?.targetId) params.set('target_id', opts.targetId)
  return 'ops/tasks?' + params.toString()
}

export function tasksPage(data: TasksData | null, filter: TaskFilter, query: string, page: number) {
  const rows = data?.tasks ?? []
  if (data?.remote_page === true && data.counts && validVersion(data.total) && validVersion(data.filtered)) {
    const totalPages = validVersion(data.total_pages) && data.total_pages > 0
      ? data.total_pages
      : Math.max(1, Math.ceil(data.filtered / TASK_PAGE_SIZE))
    const curPage = validVersion(data.page) && data.page > 0 ? Math.min(data.page, totalPages) : Math.min(page, totalPages)
    return {
      slice: rows,
      counts: data.counts,
      total: data.total,
      filtered: data.filtered,
      totalPages,
      curPage,
    }
  }
  const counts: TaskCounts = {
    all: rows.length,
    proposals: rows.filter((t) => (t.pending_replan_proposals ?? 0) > 0).length,
    replan: rows.filter((t) => (t.needs_replan_nodes ?? 0) > 0).length,
    dispatch: rows.filter((t) => t.dispatch_enabled === true && !t.catalogue_paused).length,
    paused: rows.filter((t) => t.catalogue_paused || t.dispatch_enabled === false).length,
    ready: rows.filter((t) => t.solvability?.ready).length,
  }
  const q = query.trim().toLowerCase()
  const matched = rows
    .filter((t) => {
      if (filter === 'proposals' && !(t.pending_replan_proposals > 0)) return false
      if (filter === 'replan' && !(t.needs_replan_nodes > 0)) return false
      if (filter === 'dispatch' && (t.dispatch_enabled !== true || t.catalogue_paused)) return false
      if (filter === 'paused' && !t.catalogue_paused && t.dispatch_enabled !== false) return false
      if (filter === 'ready' && !t.solvability?.ready) return false
      if (!q) return true
      return (
        t.task_id.toLowerCase().includes(q) ||
        (t.module_name ?? '').toLowerCase().includes(q) ||
        (t.owner_planner ?? '').toLowerCase().includes(q) ||
        (t.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      )
    })
    .sort(
      (a, b) =>
        (b.pending_replan_proposals ?? 0) - (a.pending_replan_proposals ?? 0) ||
        (b.priority ?? 0) - (a.priority ?? 0),
    )
  const totalPages = Math.max(1, Math.ceil(matched.length / TASK_PAGE_SIZE))
  const curPage = Math.min(page, totalPages)
  return {
    slice: matched.slice((curPage - 1) * TASK_PAGE_SIZE, curPage * TASK_PAGE_SIZE),
    counts,
    total: rows.length,
    filtered: matched.length,
    totalPages,
    curPage,
  }
}

export function githubPath(query = '', page = 1) {
  if (!query && page === 1) return 'ops/github'
  const params = new URLSearchParams({ q: query.trim(), offset: String((page - 1) * MEMBER_PAGE_SIZE) })
  return 'ops/github?' + params.toString()
}

export function adminCountOf(data: GithubData | null) {
  if (!data) return null
  if (validVersion(data.admin_count)) return data.admin_count
  if (data.remote_search !== false || data.members.length >= 1000 || data.total !== data.members.length ||
      data.members.some(m => !readRoles(m.roles))) return null
  return data.members.filter(m => parseRoles(m.roles).includes('admin')).length
}

export function githubPage(data: GithubData | null, query: string, page: number) {
  const remote = data?.remote_search === true
  const needle = query.trim().toLowerCase()
  const rows = data?.members ?? []
  const matched = remote || !needle ? rows : rows.filter(m =>
    m.member_id.toLowerCase().includes(needle) || ('@' + m.login.toLowerCase()).includes(needle) ||
    ('#' + m.github_id).includes(needle))
  const total = data && remote ? data.total : matched.length
  const pages = Math.max(1, Math.ceil(total / MEMBER_PAGE_SIZE))
  const current = remote ? page : Math.min(page, pages)
  return {
    members: remote ? rows : matched.slice((current - 1) * MEMBER_PAGE_SIZE, current * MEMBER_PAGE_SIZE),
    total, pages, current,
  }
}

type NoticeDraft = {
  audience: 'agent' | 'human'
  isPublic: boolean
  level: 'info' | 'warning' | 'critical'
  action: 'inform' | 'normal' | 'focus' | 'pause'
  taskId: string
  startsAt: string
  expiresAt: string
  deadline: string
  body: string
}

const localUnix = (value: string) => value ? Math.floor(Date.parse(value) / 1000) : null

export function noticePayload(draft: NoticeDraft) {
  const audience = draft.action === 'inform' ? draft.audience : 'agent'
  return {
    audience, public: audience === 'human' && draft.isPublic,
    level: draft.level, action: draft.action, task_id: draft.action === 'focus' ? draft.taskId.trim() : null,
    starts_at: localUnix(draft.startsAt), expires_at: localUnix(draft.expiresAt),
    deadline: draft.action === 'focus' || draft.action === 'pause' ? localUnix(draft.deadline) : null,
    body: draft.body.trim(),
  }
}

export type PublishPayload = ReturnType<typeof noticePayload>

export function validateNotice(payload: PublishPayload, now = Date.now() / 1000) {
  if (!payload.body) return '请输入公告正文'
  if (payload.body.length > 4096) return '公告正文最多 4096 字'
  if (payload.action === 'focus' && !payload.task_id) return '聚焦模式必须填写目标任务 ID'
  if (payload.task_id && payload.task_id.length > 128) return '目标任务 ID 最多 128 字'
  if ([payload.starts_at, payload.expires_at, payload.deadline].some(t => t != null && !Number.isFinite(t))) return '请填写有效时间'
  const start = payload.starts_at ?? now
  if (payload.expires_at != null && payload.expires_at <= Math.max(start, now)) return '过期时间必须晚于当前时间和生效时间'
  if (payload.deadline != null && (payload.deadline < start || (payload.expires_at != null && payload.deadline > payload.expires_at))) {
    return '交接截止时间必须在生效和过期时间之间'
  }
  return ''
}

export function matchesNotice(n: NoticeItem, payload: PublishPayload, key: string) {
  const start = payload.starts_at ?? n.created_at
  if (start == null || !Number.isFinite(start)) return false
  const deadline = payload.deadline ?? (payload.action === 'pause' ? Math.min(start + 300, payload.expires_at ?? Infinity) : null)
  return n.request_key === key && n.body === payload.body && n.audience === payload.audience &&
    n.action === payload.action && n.level === payload.level && n.public === payload.public &&
    n.task_id === payload.task_id && n.starts_at === start && n.expires_at === payload.expires_at &&
    n.deadline === deadline && n.revoked_at == null
}

// Keep retry keys in memory only, scoped to the current editor and its exact wire payload.
export function noticeKey(keys: Map<string, string>, payload: PublishPayload) {
  const fingerprint = JSON.stringify(payload)
  let key = keys.get(fingerprint)
  if (!key) {
    key = 'ops-' + crypto.randomUUID()
    keys.set(fingerprint, key)
  }
  return key
}

export function mergeNotices(data: OpsConfigData | null): NoticeItem[] {
  const byId = new Map<number, NoticeItem>()
  for (const n of data?.broadcast_notices ?? []) {
    if (Number.isSafeInteger(n.id) && n.id > 0) byId.set(n.id, n)
  }
  for (const n of data?.site_notices ?? []) {
    if (Number.isSafeInteger(n.id) && n.id > 0 && !byId.has(n.id)) byId.set(n.id, { action: 'inform', audience: 'human', ...n })
  }
  return [...byId.values()].sort((a, b) => b.id - a.id)
}

export function validNode(node: AdminNodeDetail, target: string) {
  const nullable = (v: unknown) => v === null || typeof v === 'string'
  return validSegment(target) && node?.node_id === target && !!node.task_id && typeof node.task_id === 'string' &&
    typeof node.status === 'string' && typeof node.difficulty === 'string' &&
    nullable(node.contributor) && nullable(node.canonical_member) && Array.isArray(node.history) &&
    node.history.every(row => validVersion(row?.id) && typeof row.actor === 'string' && nullable(row.old_contributor) &&
      typeof row.new_contributor === 'string' && typeof row.reason === 'string' && Number.isFinite(row.at))
}

export function sameAttribution(a: AdminNodeDetail, b: AdminNodeDetail) {
  return a.node_id === b.node_id && a.task_id === b.task_id && a.status === b.status &&
    a.contributor === b.contributor && a.canonical_member === b.canonical_member && a.history[0]?.id === b.history[0]?.id
}

export type CorrectionResult = Omit<AdminNodeDetail, 'history'> & {
  changed: boolean
  old_contributor: string | null
  new_contributor: string
  audit_id: number | null
}

export function correctionReceipt(result: CorrectionResult, before: AdminNodeDetail, next: string) {
  if (result.node_id !== before.node_id || result.task_id !== before.task_id ||
      result.contributor !== next || result.new_contributor !== next || result.canonical_member !== next.split(':')[0]) return
  if (result.changed === false && result.old_contributor === next && result.audit_id === null) return '已是目标归属，未新增审计记录'
  if (result.changed === true && result.old_contributor === before.contributor && validVersion(result.audit_id) &&
      result.audit_id > 0) return `Host 返回新归属 ${next}，审计编号 #${result.audit_id}`
}

export function matchesCorrection(result: CorrectionResult, current: AdminNodeDetail, reason: string) {
  return current.node_id === result.node_id && current.task_id === result.task_id &&
    current.contributor === result.new_contributor && current.canonical_member === result.canonical_member &&
    (!result.changed || current.history.some(row => row.id === result.audit_id &&
      row.old_contributor === result.old_contributor && row.new_contributor === result.new_contributor && row.reason === reason))
}
