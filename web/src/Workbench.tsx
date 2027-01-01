import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  GitPullRequest,
  KeyRound,
  ListChecks,
  Megaphone,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  UserCheck,
  Users,
} from 'lucide-react'
import { api, errorMessage, Failure, fmtTime } from './api'
import type {
  AdminNodeDetail,
  BusinessAction,
  GithubData,
  GithubMember,
  NoticeItem,
  OpsConfigData,
  Session,
  SettingEntry,
  TaskFilter,
  TaskItem,
  TaskProposal,
  TasksData,
  TokenRow,
} from './types'
import {
  activeDynamic, adminCountOf, businessRestriction, canReload, correctionReceipt, editableSetting, githubPage, githubPath,
  matchesCorrection, matchesNotice, mergeNotices, noticeKey, noticePayload, parseRoles, readRoles, sameAttribution,
  sameRoles, tasksPage, tasksPath, tokenRoles, validateNotice, validNode, validPriority, validSegment, validVersion, type CorrectionResult,
} from './opsPolicy'
import './workbench.css'

type PageProps = {
  session: Session
  onAuthLost: () => void
  onRefreshAll: () => void
}

function useDetail<T>(onAuthLost: () => void) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [receivedAt, setReceivedAt] = useState<number>()
  const sequence = useRef(0)
  useEffect(() => () => { sequence.current++ }, [])

  function clear() {
    sequence.current++
    setData(null)
    setLoading(false)
    setError('')
    setReceivedAt(undefined)
  }

  async function read(fetch: () => Promise<T>, valid: (result: T) => boolean) {
    const current = ++sequence.current
    setLoading(true)
    try {
      const result = await fetch()
      if (current !== sequence.current) return
      if (!valid(result)) {
        setError('响应缺少必要字段，请重新读取')
        return
      }
      setData(result)
      setReceivedAt(Date.now() / 1000)
      setError('')
      return result
    } catch (e) {
      if (current !== sequence.current) return
      if (e instanceof Failure && (e.status === 401 || e.status === 403 || e.status === 404)) {
        setData(null)
        setReceivedAt(undefined)
        if (e.status === 401) onAuthLost()
      }
      setError(errorMessage(e))
    } finally {
      if (current === sequence.current) setLoading(false)
    }
  }
  return { data, loading, error, receivedAt, read, clear, ready: !!receivedAt && !loading && !error }
}

function DetailStatus({ source, detail, session, action }: {
  source: string
  action: BusinessAction
  detail: { receivedAt?: number; loading: boolean; error: string }
  session: Session
}) {
  return (
    <div className="wb-detail">
      <span role="status">
        {source} · {detail.receivedAt ? `上次读取 ${fmtTime(detail.receivedAt)}` : '尚未读取'}
        {detail.loading && ' · 正在读取…'}
        {detail.error && detail.receivedAt && ' · 上次数据可能已过期'}
      </span>
      <span>{businessRestriction(session, action) ?? '操作由 Host 核验权限'}</span>
      {detail.error && <div className="wb-sub-banner" role="alert">读取失败 · {detail.error}</div>}
    </div>
  )
}

type Change<T, R> = {
  action: BusinessAction
  title: string
  target: string
  preview: React.ReactNode
  before?: () => Promise<string | undefined>
  send: () => Promise<T>
  read: () => Promise<R | undefined>
  receipt: (result: T) => string | undefined
  matches: (result: T, current: R) => boolean
  done?: () => void
}

function useChange({ session, onAuthLost, onRefreshAll }: PageProps) {
  const [confirm, setConfirm] = useState<{ title: string; target: string; preview: React.ReactNode; blocked?: string; run: () => Promise<void> }>()
  const [message, setMessage] = useState<{ text: string; warning?: boolean }>()
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  function review<T, R>(change: Change<T, R>) {
    if (locked.current || confirm) return
    const { title, target, preview } = change
    const blocked = businessRestriction(session, change.action)
    async function run() {
      if (!active.current || locked.current || blocked) return
      locked.current = true
      setBusy(true)
      setConfirm(undefined)
      const report = (text: string, warning = false) => setMessage({ text: `${title} · ${target} · ${text}`, warning })
      let sent = false
      try {
        report('正在核对当前状态…')
        const issue = await change.before?.()
        if (!active.current) return
        const reason = issue || businessRestriction(session, change.action)
        if (reason) {
          report('未提交。' + reason, true)
          return
        }
        report('正在等待 Host 回执…')
        sent = true
        const result = await change.send()
        if (!active.current) return
        const receipt = change.receipt(result)
        report((receipt ?? '回执不完整') + '，正在回读…')
        const current = await change.read()
        if (!active.current) return
        if (!receipt) report('回执不完整，结果待核对。请查看最新记录，勿重复提交。', true)
        else if (!current) report(receipt + '。回读失败，当前状态待核对。', true)
        else if (!change.matches(result, current)) report(receipt + '。回读不一致或未找到对象，请核对当前状态。', true)
        else {
          report(receipt + '，已回读核对。')
          change.done?.()
        }
      } catch (e) {
        if (!active.current) return
        if (e instanceof Failure && e.status === 401) {
          onAuthLost()
          return
        }
        const code = e instanceof Failure ? e.status : 0
        const reason = !sent ? '未提交' : code === 409 ? '版本冲突，请核对最新值后重新确认' :
          code >= 400 && code < 500 ? '请求被拒绝' : '结果未知，请先核对，勿重复提交'
        report(reason + '。' + errorMessage(e), true)
        if (sent) {
          const current = await change.read()
          if (active.current) report(reason + '。' + errorMessage(e) +
            (current ? '。已重新读取详情，请核对当前状态。' : '。回读失败，当前状态待核对。'), true)
        }
      } finally {
        if (active.current && sent) onRefreshAll()
        locked.current = false
        setBusy(false)
      }
    }
    setConfirm({ title, target, preview, blocked, run })
  }

  const feedback = (
    <>
      {message && <div role={message.warning ? 'alert' : 'status'} className={`wb-sub-banner ${message.warning ? '' : busy ? 'working' : 'ok'}`}>{message.text}</div>}
      {confirm && (
        <ModalDialog title={confirm.blocked ? `仅预览 · ${confirm.title}` : confirm.title} onClose={() => setConfirm(undefined)}>
          <strong>{confirm.target}</strong>
          {confirm.preview}
          {confirm.blocked ? (
            <>
              <p className="wb-sub-banner working">仅在此页面预览，未发送任何变更。{confirm.blocked}</p>
              <div className="row"><button type="button" className="btn" onClick={() => setConfirm(undefined)}>返回编辑</button></div>
            </>
          ) : (
            <div className="row">
              <button type="button" className="btn" onClick={() => setConfirm(undefined)}>取消</button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void confirm.run()}>确认{confirm.title}</button>
            </div>
          )}
        </ModalDialog>
      )}
    </>
  )
  return { review, feedback, busy, clear: () => setMessage(undefined) }
}

function hasVerifierRole(roles: string[]) {
  return roles.some((r) => r === 'verifier' || r === 'draft_verifier' || r === 'trusted_verifier')
}

function ModalDialog({
  title,
  large = false,
  onClose,
  children,
}: {
  title: string
  large?: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const labelId = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={labelId}
      className={large ? 'wb-modal-lg' : 'wb-modal'}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="stack">
        <div className="panel-head" style={{ marginBottom: 4 }}>
          <h2 id={labelId}>{title}</h2>
          <button type="button" className="btn sm" onClick={onClose}>
            关闭
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

/* =========================== 1. 任务与提案管理 =========================== */

export function TasksPage(props: PageProps) {
  const { session, onAuthLost } = props
  const detail = useDetail<TasksData>(onAuthLost)
  const { loading } = detail
  const change = useChange(props)
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [filter, setFilter] = useState<TaskFilter>('all')
  const [page, setPage] = useState(1)
  // Priority edit state
  const [priorityTarget, setPriorityTarget] = useState<TaskItem | null>(null)
  const [priorityDraft, setPriorityDraft] = useState('')

  // Proposals modal state
  const [proposalTask, setProposalTask] = useState<TaskItem | null>(null)
  const proposalDetail = useDetail<{ proposals: TaskProposal[] }>(onAuthLost)
  const proposals = proposalDetail.data?.proposals ?? []
  const writable = !businessRestriction(session, 'task.policy') && detail.ready && !change.busy

  const validTaskRow = (t: unknown): t is TaskItem => {
    const row = t as TaskItem | null
    return typeof row?.task_id === 'string' &&
      (row.tags == null || (Array.isArray(row.tags) && row.tags.every(tag => typeof tag === 'string')))
  }

  function loadTasks(
    nextFilter = filter,
    nextQuery = appliedSearch,
    nextPage = page,
    opts?: { refresh?: boolean; targetId?: string },
  ) {
    return detail.read(
      () => api<TasksData>(tasksPath(nextFilter, nextQuery, nextPage, opts)),
      res => Array.isArray(res.tasks) && res.tasks.every(validTaskRow) &&
        (res.target === undefined || res.target === null || validTaskRow(res.target)),
    )
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedSearch((prev) => {
        const trimmed = search.trim()
        if (prev !== trimmed) setPage(1)
        return trimmed
      })
    }, search.trim() === appliedSearch ? 0 : 200)
    return () => clearTimeout(timer)
  }, [search, appliedSearch])

  useEffect(() => {
    void loadTasks(filter, appliedSearch, page)
  }, [filter, appliedSearch, page])

  const { slice, counts, total: totalCount, filtered: filteredCount, totalPages, curPage } = useMemo(
    () => tasksPage(detail.data, filter, appliedSearch, page),
    [detail.data, filter, appliedSearch, page],
  )

  function findTarget(res: TasksData | undefined, taskId: string) {
    if (!res) return undefined
    if (res.target !== undefined) return res.target ?? undefined
    return res.tasks.find(t => t.task_id === taskId)
  }

  function updatePolicy(task: TaskItem, policy: { priority: number } | { dispatch_enabled: boolean }) {
    if (!writable || !validSegment(task.task_id)) return
    const priority = 'priority' in policy
    if (priority && (!validPriority(policy.priority) || policy.priority === task.priority)) return
    if (!priority && typeof task.dispatch_enabled !== 'boolean') return
    const summary = priority ? `优先级 ${task.priority} → ${policy.priority}` :
      policy.dispatch_enabled ? '暂停调度 → 开启调度' : '开启调度 → 暂停调度'
    const matches = (row?: Partial<TaskItem>) => row?.task_id === task.task_id &&
      (priority ? row.priority === policy.priority : row.dispatch_enabled === policy.dispatch_enabled)
    const reload = () => loadTasks(filter, appliedSearch, curPage, { refresh: true, targetId: task.task_id })
    change.review({
      action: 'task.policy',
      title: priority ? '调整优先级' : policy.dispatch_enabled ? '开启调度' : '暂停调度',
      target: task.task_id,
      preview: <p>{summary}。仅影响该任务的后续派单，其他任务和全站维护状态不变。</p>,
      before: async () => {
        const latest = findTarget(await reload(), task.task_id)
        if (!latest || latest.status !== task.status || latest.priority !== task.priority ||
            latest.dispatch_enabled !== task.dispatch_enabled) return '任务缺失或策略已变化，请核对后重新确认。'
      },
      send: () => api<Partial<TaskItem>>(`ops/tasks/${encodeURIComponent(task.task_id)}/policy`, policy, session.csrf),
      read: reload,
      receipt: result => matches(result) ? summary : undefined,
      matches: (_, current) => matches(findTarget(current, task.task_id)),
    })
  }

  function openProposals(task: TaskItem) {
    if (!validSegment(task.task_id)) return
    setProposalTask(task)
    proposalDetail.clear()
    void proposalDetail.read(
      () => api<{ proposals: TaskProposal[] }>(`ops/tasks/${encodeURIComponent(task.task_id)}/proposals?status=PENDING`),
      result => Array.isArray(result.proposals) && result.proposals.every(p => typeof p?.proposal_id === 'string'),
    )
  }

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <h2>
            <ListChecks size={18} />
            任务调度与重拆提案
            {detail.data && <span className="tag" role="status">{filteredCount} / {totalCount}</span>}
          </h2>
          <button type="button" className="btn sm" onClick={() => void loadTasks(filter, appliedSearch, curPage, { refresh: true })} disabled={loading || change.busy}>
            <RefreshCw size={14} className={loading ? 'rotate' : ''} /> 刷新任务
          </button>
        </div>

        <DetailStatus source="任务列表" detail={detail} session={session} action="task.policy" />
        <p className="wb-guide">优先级范围 1–100。目录暂停仅供查看。请在用户站对应任务的工作台调整策略或使用具名账号独立审核提案。</p>
        {change.feedback}

        <div className="wb-toolbar">
          <label className="search">
            <Search size={16} />
            <input
              type="search"
              aria-label="按任务 ID、模块、负责人或标签筛选任务"
              placeholder="筛选任务 / 模块 / 负责人 / 标签"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(1)
              }}
            />
          </label>
          <div className="wb-chips" role="group" aria-label="任务筛选">
            {(
              [
                ['all', `全部 (${counts.all})`],
                ['proposals', `待审提案 (${counts.proposals})`],
                ['replan', `需重拆 (${counts.replan})`],
                ['dispatch', `调度中 (${counts.dispatch})`],
                ['paused', `已暂停 (${counts.paused})`],
                ['ready', `可解 (${counts.ready})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="wb-chip"
                aria-pressed={filter === key}
                onClick={() => {
                  setFilter(key)
                  setPage(1)
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {detail.error && !detail.data ? null : !detail.data ? (
          <div className="empty">正在加载任务列表…</div>
        ) : slice.length ? (
          <>
            <div className="table-scroll">
              <table className="data-table" aria-label="任务调度与提案">
                <thead>
                  <tr>
                    <th>任务 / 模块</th>
                    <th>状态与调度</th>
                    <th>优先级</th>
                    <th>进度（叶 / 开放 / 租约）</th>
                    <th>重拆 / 待审提案</th>
                    <th style={{ textAlign: 'right' }}>运维操作</th>
                  </tr>
                </thead>
                <tbody>
                  {slice.map((t) => {
                    return (
                      <tr key={t.task_id}>
                        <td>
                          <code>{t.task_id}</code>
                          {t.module_name && <span className="wb-cell-sub">{t.module_name}</span>}
                          {t.owner_planner && <span className="wb-cell-sub">Planner: {t.owner_planner}</span>}
                        </td>
                        <td>
                          <div className="wb-tags">
                            <span className={`tag ${t.status === 'ACTIVE' ? 'ok' : t.status === 'FAILED' ? 'bad' : ''}`}>
                              {t.status}
                            </span>
                            <span className={`tag ${t.dispatch_enabled === true ? 'ok' : t.dispatch_enabled === false ? 'bad' : ''}`}>
                              {t.dispatch_enabled === true ? '调度开启' : t.dispatch_enabled === false ? '调度暂停' : '调度未知'}
                            </span>
                            {t.catalogue_paused && <span className="tag">目录暂停</span>}
                            {t.solvability?.ready && <span className="tag ok">可解</span>}
                          </div>
                        </td>
                        <td className="numeric">{t.priority ?? '—'}</td>
                        <td className="numeric">
                          {t.verified_leaves ?? '—'} / {t.total_leaves ?? '—'}
                          <span className="wb-cell-sub">
                            开放 {t.open_nodes ?? '—'} · 租约 {t.leased_nodes ?? '—'}
                          </span>
                        </td>
                        <td className="numeric">
                          <div className="wb-tags">
                            {t.needs_replan_nodes > 0 && <span className="tag bad">重拆 {t.needs_replan_nodes}</span>}
                            {t.pending_replan_proposals > 0 ? (
                              <button
                                type="button"
                                className="btn sm primary"
                                disabled={!validSegment(t.task_id)}
                                onClick={() => void openProposals(t)}
                              >
                                <GitPullRequest size={13} /> 查看提案 ({t.pending_replan_proposals})
                              </button>
                            ) : (
                              <span className="subtle">{t.pending_replan_proposals === 0 ? '0' : '—'}</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="wb-actions">
                            <button
                              type="button"
                              className="btn sm"
                              disabled={!writable || !validSegment(t.task_id) || typeof t.dispatch_enabled !== 'boolean'}
                              onClick={() => updatePolicy(t, { dispatch_enabled: !t.dispatch_enabled })}
                            >
                              {t.dispatch_enabled ? '暂停调度' : '开启调度'}
                            </button>
                            <button
                              type="button"
                              className="btn sm"
                              disabled={!writable || !validSegment(t.task_id) || !Number.isSafeInteger(t.priority)}
                              onClick={() => {
                                setPriorityTarget(t)
                                setPriorityDraft(String(t.priority))
                              }}
                            >
                              优先级
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="row" style={{ marginTop: 14 }}>
                <span className="subtle" style={{ marginRight: 'auto' }}>
                  第 {curPage} / {totalPages} 页（共 {filteredCount} 条）
                </span>
                <button type="button" className="btn sm" disabled={loading || curPage <= 1} onClick={() => setPage(Math.max(1, curPage - 1))}>
                  上一页
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={loading || curPage >= totalPages}
                  onClick={() => setPage(Math.min(totalPages, curPage + 1))}
                >
                  下一页
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="empty">{totalCount ? '没有匹配筛选条件的任务' : '本次读取未返回任务'}</div>
        )}
      </section>

      {priorityTarget && (
        <ModalDialog title={`调整优先级 · ${priorityTarget.task_id}`} onClose={() => setPriorityTarget(null)}>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault()
              const n = Number(priorityDraft)
              if (!validPriority(n) || n === priorityTarget.priority) return
              const target = priorityTarget
              setPriorityTarget(null)
              updatePolicy(target, { priority: n })
            }}
          >
            <label className="wb-field">
              <span>优先级（整数 1–100，当前为 {priorityTarget.priority}）</span>
              <input
                type="number"
                min={1}
                max={100}
                step={1}
                required
                value={priorityDraft}
                onChange={(e) => setPriorityDraft(e.target.value)}
              />
            </label>
            <div className="row">
              <button type="button" className="btn" onClick={() => setPriorityTarget(null)}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={!writable || !validPriority(Number(priorityDraft)) || Number(priorityDraft) === priorityTarget.priority}>
                预览变更
              </button>
            </div>
          </form>
        </ModalDialog>
      )}

      {proposalTask && (
        <ModalDialog title={`待审重拆提案 · ${proposalTask.task_id}`} large onClose={() => { proposalDetail.clear(); setProposalTask(null) }}>
          <p className="subtle">控制台使用共享身份，仅供查看。请由具备该任务管理权限且非提案人的成员登录用户站，进入对应任务的工作台审核。驳回时需填写理由。</p>
          <button type="button" className="btn sm" disabled={proposalDetail.loading} onClick={() => openProposals(proposalTask)}>重新读取提案</button>
          {proposalDetail.error ? (
            <div className="wb-sub-banner" role="alert">{proposalDetail.error}</div>
          ) : proposalDetail.loading ? (
            <div className="empty">正在读取提案列表…</div>
          ) : proposals.length ? (
            <div className="stack">
              {proposals.map((p) => (
                <div key={p.proposal_id} className="wb-setting-card">
                  <div className="wb-setting-head">
                    <div>
                      <code>{p.proposal_id}</code>
                      <span className="wb-cell-sub">
                        目标节点：{p.target_node_id || p.node_id || '—'} · 提案人：
                        {p.proposer_member || p.proposer || p.author || '—'}
                        {p.proposer_model_id ? ` (${p.proposer_model_id})` : ''} · 新子节点：
                        {Array.isArray(p.child_specs) ? p.child_specs.length : Array.isArray(p.children) ? p.children.length : '—'}
                        {' · '}
                        {fmtTime(p.created_at)}
                      </span>
                    </div>
                    <span className="tag">{p.status || '待审批'}</span>
                  </div>
                  {(p.rationale || p.reason || p.summary) && (
                    <p className="subtle">{String(p.rationale || p.reason || p.summary)}</p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="empty">该任务当前没有待审批提案</div>
          )}
        </ModalDialog>
      )}
    </div>
  )
}

/* =========================== 2. 公告与设置 =========================== */

const SETTING_LABELS: Record<string, string> = {
  planner_can_create_tasks: '成员 Planner 建题权限',
}

type ModelTier = { model_id: string; tier: string; aliases: string[]; version: string }

function ModelCatalog({ session, onAuthLost }: Pick<PageProps, 'session' | 'onAuthLost'>) {
  const detail = useDetail<{ models: ModelTier[] }>(onAuthLost)
  const [query, setQuery] = useState('')
  const [tier, setTier] = useState('')
  const models = detail.ready ? detail.data?.models : undefined
  const needle = query.trim().toLowerCase()
  const visible = models?.filter(row =>
    (!tier || row.tier === tier) &&
    (!needle || [row.model_id, ...row.aliases].some(name => name.toLowerCase().includes(needle))),
  )

  function load() {
    return detail.read(() => api<{ models: ModelTier[] }>('ops/model-tiers'), result =>
      Array.isArray(result.models) && result.models.every(row =>
        typeof row?.model_id === 'string' && typeof row.tier === 'string' && typeof row.version === 'string' &&
        Array.isArray(row.aliases) && row.aliases.every(alias => typeof alias === 'string')))
  }

  return (
    <section className="panel" aria-label="全局模型目录">
      <div className="panel-head">
        <h2><ListChecks size={18} />全局模型目录</h2>
        {session.mode === 'live' &&
          <button type="button" className="btn sm" disabled={detail.loading} onClick={() => void load()}>
            <RefreshCw size={14} className={detail.loading ? 'rotate' : ''} />
            {detail.loading ? '读取中…' : detail.receivedAt ? '刷新目录' : '读取目录'}
          </button>}
      </div>
      <p className="wb-guide">
        {session.mode === 'demo' ? '演示环境未连接 Host，无法读取模型目录。' :
          '这里只展示全局目录。成员精确规则优先，其次是全局精确规则、全局通配符和基础目录。成员实际档位可能不同。'}
      </p>
      {detail.error && <div className="wb-sub-banner" role="alert">{detail.error}</div>}
      {models && visible && (
        <>
          <div className="wb-toolbar">
            <label className="search">
              <Search size={16} />
              <input type="search" aria-label="搜索模型 ID 或别名" placeholder="搜索模型 ID 或别名"
                value={query} onChange={e => setQuery(e.target.value)} />
            </label>
            <select aria-label="模型档位" className="btn sm" value={tier} onChange={e => setTier(e.target.value)}>
              <option value="">全部档位</option>
              {['S', 'A', 'B', 'C', 'U'].map(value => <option key={value}>{value}</option>)}
            </select>
            <span className="subtle" role="status">显示 {visible.length} / {models.length} 条 · 读取于 {fmtTime(detail.receivedAt)}</span>
          </div>
          {visible.length ? (
            <div className="table-scroll">
              <table className="data-table" aria-label="全局模型档位">
                <thead><tr><th>模型 ID</th><th>档位</th><th>别名</th><th>条目版本</th></tr></thead>
                <tbody>
                  {visible.map(row => (
                    <tr key={row.model_id}>
                      <td className="wb-wrap"><code>{row.model_id}</code></td>
                      <td><span className="tag">{row.tier}</span></td>
                      <td className="wb-wrap">{row.aliases.join('、') || '—'}</td>
                      <td className="wb-wrap"><code>{row.version}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="empty">{models.length ? '没有匹配的模型' : '全局模型目录为空'}</div>}
        </>
      )}
    </section>
  )
}

export function ConfigPage(props: PageProps) {
  const { session, onAuthLost } = props
  const detail = useDetail<OpsConfigData>(onAuthLost)
  const { data, loading } = detail
  const change = useChange(props)
  const { busy } = change

  // Publish notice form
  const [audience, setAudience] = useState<'human' | 'agent'>('human')
  const [isPublic, setIsPublic] = useState(false)
  const [level, setLevel] = useState<'info' | 'warning' | 'critical'>('info')
  const [action, setAction] = useState<'inform' | 'normal' | 'focus' | 'pause'>('inform')
  const [taskId, setTaskId] = useState('')
  const [startsAt, setStartsAt] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [deadline, setDeadline] = useState('')
  const [body, setBody] = useState('')
  const keys = useRef(new Map<string, string>())
  const scheduling = action !== 'inform'
  const publishAction = scheduling ? 'notice.schedule' : 'notice.publish'
  const writable = (operation: BusinessAction) => !businessRestriction(session, operation) && detail.ready && !busy
  const localPreview = !!businessRestriction(session, publishAction)

  useEffect(() => {
    if (scheduling && audience !== 'agent') setAudience('agent')
    if (audience !== 'human' && isPublic) setIsPublic(false)
  }, [scheduling, audience, isPublic])

  function loadConfig() {
    return detail.read(() => api<OpsConfigData>('ops/config'), result =>
      !!result.settings && typeof result.settings === 'object' && !Array.isArray(result.settings) &&
      Array.isArray(result.deployment) && result.deployment.every(row => typeof row?.label === 'string') &&
      (session.mode === 'demo' || [result.site_notices, result.broadcast_notices].every(rows =>
        Array.isArray(rows) && rows.every(n => validVersion(n?.id) && n.id > 0 && typeof n.body === 'string'))))
  }

  useEffect(() => {
    void loadConfig()
  }, [])

  const mergedNotices = useMemo(() => mergeNotices(data), [data])
  const payload = noticePayload({ audience, isPublic, level, action, taskId, startsAt, expiresAt, deadline, body })
  const issue = validateNotice(payload)

  function publishNotice(e: FormEvent) {
    e.preventDefault()
    if (busy || issue || (!localPreview && !writable(publishAction))) return
    const key = localPreview ? '' : noticeKey(keys.current, payload)
    const scope = payload.audience === 'agent' ? '所有已接入智能体' : payload.public ? '全体成员及匿名访客' : '全体登录成员'
    const schedule = data?.schedule
    const title = { inform: '发布公告', normal: '恢复正常调度', pause: '发布暂停接单广播', focus: '发布聚焦广播' }[action]
    const matchesDraft = (n: NoticeItem) => matchesNotice(n, payload, key)
    change.review({
      action: publishAction,
      title, target: scope,
      preview: <>
        <dl className="wb-kv">
          <dt>级别与动作</dt><dd>{level} · {action}{payload.task_id && ' · ' + payload.task_id}</dd>
          <dt>生效时间</dt><dd>{startsAt ? fmtTime(payload.starts_at) : '立即'}</dd>
          <dt>过期时间</dt><dd>{expiresAt ? fmtTime(payload.expires_at) : '未指定'}</dd>
          {(action === 'pause' || action === 'focus') &&
            <><dt>交接截止</dt><dd>{deadline ? fmtTime(payload.deadline) : action === 'pause' ? '默认生效后 5 分钟，最晚至过期时间' : '未指定'}</dd></>}
        </dl>
        {scheduling && <p>当前调度 {schedule?.mode || '未知'} · 第 {schedule?.generation ?? '—'} 代。
          {action === 'pause' ? '所有智能体将暂停领取新任务，现有租约可能缩短至交接截止。发布 normal 广播可恢复常规调度。'
            : action === 'focus' ? '所有智能体将聚焦指定任务。指定截止时间可能缩短其他任务租约。发布 normal 广播可恢复常规调度。' : '将结束现有暂停或聚焦策略。'}
        </p>}
        <div className="wb-preview">{payload.body}</div>
      </>,
      before: async () => {
        const current = await loadConfig()
        if (!current) return '未能核对公告与调度状态。'
        if (scheduling && (!schedule?.mode || !validVersion(schedule.generation) ||
            current.schedule?.generation !== schedule.generation || current.schedule?.mode !== schedule.mode ||
            current.schedule?.task_id !== schedule.task_id || current.schedule?.deadline !== schedule.deadline ||
            current.schedule?.starts_at !== schedule.starts_at || current.schedule?.expires_at !== schedule.expires_at)) {
          return '调度状态已变化，请重新确认。'
        }
        const previous = mergeNotices(current).find(n => n.request_key === key)
        if (previous) return `已查到同一请求的公告 #${previous.id}，请核对公告记录。`
        return validateNotice(payload) || undefined
      },
      send: () => api<NoticeItem & { request_key: string }>('ops/notices', { ...payload, request_key: key }, session.csrf),
      read: loadConfig,
      receipt: n => validVersion(n.id) && n.id > 0 && n.request_key === key && matchesDraft(n) ? `Host 已返回公告 #${n.id}` : undefined,
      matches: (n, current) => mergeNotices(current).some(row => row.id === n.id && matchesDraft(row) &&
        row.starts_at === n.starts_at && row.deadline === n.deadline),
      done: () => {
        keys.current.delete(JSON.stringify(payload))
        setBody('')
        setTaskId('')
        setStartsAt('')
        setExpiresAt('')
        setDeadline('')
        setAction('inform')
        setIsPublic(false)
        setLevel('info')
        setAudience('human')
      },
    })
  }

  function revokeNotice(notice: NoticeItem) {
    if (!writable('notice.revoke') || notice.revoked_at || notice.action !== 'inform') return
    const id = notice.id
    const scope = notice.audience === 'agent' ? '智能体' : notice.public ? '全体成员及匿名访客' : '全体登录成员'
    change.review({
      action: 'notice.revoke',
      title: '撤销公告', target: `#${id} · ${scope}`,
      preview: <><p>撤销后不再展示这条公告，无法恢复。</p><div className="wb-preview">{notice.body}</div></>,
      before: async () => {
        const row = mergeNotices(await loadConfig() ?? null).find(n => n.id === id)
        if (!row || row.revoked_at || row.body !== notice.body || row.action !== notice.action ||
          row.audience !== notice.audience || row.public !== notice.public || row.starts_at !== notice.starts_at ||
          row.expires_at !== notice.expires_at || (row.expires_at && row.expires_at <= Date.now() / 1000)) {
          return '该公告已变化、已失效或无法读取。'
        }
      },
      send: () => api<{ revoked: number }>('ops/notices/revoke', { notice_id: id }, session.csrf),
      read: loadConfig,
      receipt: res => res.revoked === id ? 'Host 已返回撤销回执' : undefined,
      matches: (_, current) => mergeNotices(current).some(n => n.id === id && !!n.revoked_at),
    })
  }

  function saveSetting(key: string, value: boolean | null) {
    const entry = data?.settings[key]
    if (!writable('setting.update') || !editableSetting(key, entry) || (value === null && !entry.overridden)) return
    const next = value ?? entry.startup
    const expected = entry.version
    change.review({
      action: 'setting.update',
      title: value === null ? '恢复启动默认' : '变更建题权限', target: SETTING_LABELS[key],
      preview: <p>作用于全部成员 Planner。版本 v{expected}，{entry.value ? '开启' : '关闭'} → {next ? '开启' : '关闭'}。</p>,
      before: async () => {
        const fresh = (await loadConfig())?.settings[key]
        if (!editableSetting(key, fresh) || fresh.version !== expected || fresh.value !== entry.value ||
          fresh.startup !== entry.startup || fresh.overridden !== entry.overridden) return '设置或版本已变化，请核对后重新确认。'
      },
      send: () => api<SettingEntry>('ops/settings', { key, expected, value }, session.csrf),
      read: loadConfig,
      receipt: res => editableSetting(key, res) && res.version > expected && res.value === next && res.overridden === (value !== null)
        ? `Host 返回 v${res.version}，${next ? '开启' : '关闭'}` : undefined,
      matches: (res, current) => {
        const row = current.settings[key]
        return editableSetting(key, row) && row.version === res.version && row.value === next && row.overridden === res.overridden
      },
    })
  }

  function reloadTiers() {
    const tier = data?.tier_reload
    if (!writable('tiers.reload') || !tier || !canReload(tier)) return
    change.review({
      action: 'tiers.reload',
      title: '热重载分层', target: `当前 Host 进程 · 文件覆盖 v${tier.version}`,
      preview: <p>重新读取已配置的模型分层文件。全局及成员规则可能改变后续任务的模型资格，其他进程需单独核对。</p>,
      before: async () => {
        const fresh = (await loadConfig())?.tier_reload
        if (!fresh || !canReload(fresh) || fresh.version !== tier.version || fresh.digest !== tier.digest) return '重载条件或文件版本已变化，请重新核对。'
      },
      send: () => api<{ version: number; digest: string }>('ops/model-tiers/reload', {}, session.csrf),
      read: loadConfig,
      receipt: res => validVersion(res.version) && res.version > (tier.version ?? 0) && !!res.digest ? `Host 返回版本 v${res.version}` : undefined,
      matches: (res, current) => current.tier_reload?.version === res.version && current.tier_reload.digest === res.digest,
    })
  }

  const settingEntries = Object.entries(data?.settings ?? {}).filter(
    ([, v]) => v && typeof v === 'object' && 'value' in v && 'startup' in v,
  )

  return (
    <div className="stack">
      {change.feedback}

      <section className="panel">
        <div className="panel-head">
          <h2>
            <Megaphone size={18} />
            站点公告与智能体调度广播
          </h2>
          <div className="row">
            {data?.schedule?.mode && validVersion(data.schedule.generation) ? (
              <span className="tag ok">
                当前调度：{data.schedule.mode} · 代次 #{data.schedule.generation}
                {data.schedule.task_id ? ` · ${data.schedule.task_id}` : ''}
              </span>
            ) : <span className="tag">当前调度未知</span>}
            <button type="button" className="btn sm" onClick={() => void loadConfig()} disabled={loading || busy}>
              <RefreshCw size={14} className={loading ? 'rotate' : ''} /> 刷新
            </button>
          </div>
        </div>

        <DetailStatus source="配置与公告（调度取自概览缓存）" detail={detail} session={session} action={publishAction} />
        {localPreview && <p className="wb-guide">可在本页预览受众、时间和影响。草稿不会发送或保存，离开页面后清除。撤销、设置变更与重载也需分别授权。</p>}
        <form className="wb-form-grid" onSubmit={(e) => void publishNotice(e)}>
          <label className="wb-field">
            <span>受众</span>
            <select
              value={audience}
              disabled={scheduling || busy}
              onChange={(e) => {
                setAudience(e.target.value as 'human' | 'agent')
              }}
            >
              <option value="human">成员（站点公告）</option>
              <option value="agent">智能体（调度广播）</option>
            </select>
          </label>
          <label className="wb-field">
            <span>级别</span>
            <select
              value={level}
              disabled={busy}
              onChange={(e) => {
                setLevel(e.target.value as 'info' | 'warning' | 'critical')
              }}
            >
              <option value="info">info（信息）</option>
              <option value="warning">warning（提醒）</option>
              <option value="critical">critical（紧急）</option>
            </select>
          </label>
          <label className="wb-field">
            <span>动作</span>
            <select
              value={action}
              disabled={busy}
              onChange={(e) => {
                setAction(e.target.value as 'inform' | 'normal' | 'focus' | 'pause')
              }}
            >
              <option value="inform">inform（普通通知）</option>
              <option value="focus">focus（聚焦指定任务）</option>
              <option value="pause">pause（暂停接单）</option>
              <option value="normal">normal（恢复正常调度）</option>
            </select>
          </label>
          <label className="wb-field">
            <span>目标任务 ID（仅 focus）</span>
            <input
              type="text"
              maxLength={128}
              placeholder="例如 task-xxx"
              disabled={action !== 'focus' || busy}
              required={action === 'focus'}
              value={taskId}
              onChange={(e) => {
                setTaskId(e.target.value)
              }}
            />
          </label>
          <label className="wb-field">
            <span>生效时间（可选）</span>
            <input
              type="datetime-local"
              disabled={busy}
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </label>
          <label className="wb-field">
            <span>过期时间（可选）</span>
            <input
              type="datetime-local"
              disabled={busy}
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </label>
          {(action === 'focus' || action === 'pause') && (
            <label className="wb-field">
              <span>交接截止时间（可选）</span>
              <input type="datetime-local" disabled={busy} value={deadline} onChange={e => setDeadline(e.target.value)} />
            </label>
          )}
          <div className="wide">
            <label className="wb-check">
              <input
                type="checkbox"
                checked={isPublic}
                disabled={audience !== 'human' || busy}
                onChange={(e) => setIsPublic(e.target.checked)}
              />
              匿名访客可见（仅成员站点公告生效）
            </label>
          </div>
          <label className="wb-field wide">
            <span>公告正文</span>
            <textarea
              required
              maxLength={4096}
              disabled={busy}
              placeholder="输入向成员或智能体发布的公告/调度说明…"
              value={body}
              onChange={(e) => {
                setBody(e.target.value)
              }}
            />
          </label>
          {issue && body.trim() && <div className="wide wb-sub-banner" role="alert">{issue}</div>}
          <div className="wide row">
            <button type="submit" className="btn primary" disabled={busy || !!issue || (!localPreview && !writable(publishAction))}>
              {scheduling ? '预览调度广播' : '预览公告'}
            </button>
          </div>
        </form>

        <div className="table-scroll" style={{ marginTop: 20 }}>
          <table className="data-table" aria-label="最近公告与调度广播">
            <thead>
              <tr>
                <th>ID</th>
                <th>受众 / 动作</th>
                <th>正文</th>
                <th>送达 / 确认</th>
                <th>状态</th>
                <th style={{ textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {mergedNotices.slice(0, 20).map((n) => {
                const now = Date.now() / 1000
                const revoked = Boolean(n.revoked_at)
                const expired = Boolean(n.expires_at && n.expires_at <= now)
                const future = n.starts_at != null && n.starts_at > now
                const isInform = n.action === 'inform'
                const canRevoke = isInform && !revoked && !expired
                return (
                  <tr key={n.id}>
                    <td className="numeric">#{n.id}</td>
                    <td>
                      <div className="wb-tags">
                        <span className={`tag ${n.level === 'critical' ? 'bad' : 'ok'}`}>{n.level || 'info'}</span>
                        <span className="tag">{n.audience === 'agent' ? '智能体' : n.audience === 'human' ? n.public ? '成员与访客' : '成员' : '受众未知'}</span>
                        <code className="subtle">{n.action || '动作未知'}</code>
                      </div>
                    </td>
                    <td className="wb-wrap">
                      {n.body}
                      <span className="wb-cell-sub">生效 {fmtTime(n.starts_at ?? n.created_at)} · 过期 {fmtTime(n.expires_at)}</span>
                      {n.task_id && <span className="wb-cell-sub">目标 {n.task_id}</span>}
                      {n.deadline && <span className="wb-cell-sub">交接截止 {fmtTime(n.deadline)}</span>}
                    </td>
                    <td className="numeric">
                      {n.delivered != null && n.acknowledged != null ? `${n.delivered} / ${n.acknowledged}` : '—'}
                    </td>
                    <td>
                      <span className={`tag ${revoked || expired ? '' : 'ok'}`}>
                        {revoked ? '已撤销' : expired ? '已过期' : future ? '待生效' : isInform ? '生效中' : data?.schedule?.generation === n.id ? '当前调度' : '调度记录'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn sm danger"
                        disabled={!writable('notice.revoke') || !canRevoke}
                        onClick={() => revokeNotice(n)}
                      >
                        撤销
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {data && !mergedNotices.length && <div className="empty">本次读取未返回公告记录</div>}
        </div>
      </section>

      <div className="grid-two">
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Settings2 size={18} />
              运行时设置（CAS 版本锁）
            </h2>
            {data && <span className="tag">{data.persistent ? '持久化生效' : '本次运行生效'}</span>}
          </div>
          {settingEntries.length ? (
            <div className="stack">
              {settingEntries.map(([key, entry]) => {
                const supported = editableSetting(key, entry)
                return (
                  <div className="wb-setting-card" key={key}>
                    <div className="wb-setting-head">
                      <div>
                        <strong>{key === 'planner_can_create_tasks' ? SETTING_LABELS[key] : key}</strong>
                        <span className="wb-cell-sub">
                          <code>{key}</code> · 版本 v{entry.version ?? '—'} · 启动默认 {typeof entry.startup === 'boolean' ? String(entry.startup) : '—'}
                          {entry.overridden ? '（已覆盖）' : ''}
                        </span>
                      </div>
                      <span className={`tag ${entry.value === true ? 'ok' : ''}`}>{typeof entry.value === 'boolean' ? String(entry.value) : '复杂设置'}</span>
                    </div>
                    <div className="wb-actions">
                      {!supported && <span className="subtle">仅供查看，缺少有效版本或类型不受支持</span>}
                      {supported && (
                        <button
                          type="button"
                          className="btn sm primary"
                          disabled={!writable('setting.update')}
                          onClick={() => void saveSetting(key, !entry.value)}
                        >
                          切换为 {entry.value ? '关闭' : '开启'}
                        </button>
                      )}
                      {supported && entry.overridden && (
                        <button
                          type="button"
                          className="btn sm"
                          disabled={!writable('setting.update')}
                          onClick={() => void saveSetting(key, null)}
                        >
                          恢复启动默认
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="empty">暂无在线可编辑的运行时设置</div>
          )}

          {data?.tier_reload && (
            <div className="wb-setting-card" style={{ marginTop: 14 }}>
              <div className="wb-setting-head">
                <div>
                  <strong>模型分层覆盖（Model Tiers）</strong>
                  <span className="wb-cell-sub">
                    版本 v{data.tier_reload.version ?? '—'} · 全局规则 {data.tier_reload.global_rule_count ?? '—'} ·
                    成员规则 {data.tier_reload.member_rule_count ?? '—'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  disabled={!writable('tiers.reload') || !canReload(data.tier_reload)}
                  onClick={() => void reloadTiers()}
                >
                  热重载分层
                </button>
              </div>
              {!canReload(data.tier_reload) && <span className="subtle">分层文件未就绪或版本未知，暂不可重载。</span>}
              {data.tier_reload.digest && <code className="subtle">digest: {data.tier_reload.digest.slice(0, 24)}…</code>}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>
              <Settings2 size={18} />
              Host 部署配置明细
            </h2>
            {data && <span className="tag">{data.deployment.length} 项</span>}
          </div>
          {data?.deployment.length ? (
            <div className="table-scroll">
              <table className="data-table" aria-label="部署配置明细">
                <thead>
                  <tr>
                    <th>配置项</th>
                    <th>值</th>
                    <th>来源</th>
                  </tr>
                </thead>
                <tbody>
                  {data.deployment.map((row, i) => (
                    <tr key={row.label + i}>
                      <td>{row.label}</td>
                      <td className="wb-wrap"><code>{row.value}</code></td>
                      <td className="subtle">{row.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">暂无部署配置信息</div>
          )}
        </section>
      </div>
      <ModelCatalog session={session} onAuthLost={onAuthLost} />
    </div>
  )
}

/* =========================== 3. 成员与令牌 =========================== */

const PRIMARY_ROLES = ['prover', 'planner', 'admin']
const VERIFIER_ROLES = ['verifier', 'draft_verifier', 'trusted_verifier']

export function AccessPage(props: PageProps) {
  const { session, onAuthLost } = props
  const [tab, setTab] = useState<'tokens' | 'github'>('tokens')
  const tokenDetail = useDetail<{ tokens: TokenRow[] }>(onAuthLost)
  const team = useDetail<GithubData & { query: string; page: number }>(onAuthLost)
  const detail = tab === 'tokens' ? tokenDetail : team
  const tokens = tokenDetail.data?.tokens ?? []
  const github = team.data
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [memberPage, setMemberPage] = useState(1)
  const [activeOnly, setActiveOnly] = useState(true)
  const [page, setPage] = useState(1)
  const change = useChange(props)
  const [editing, setEditing] = useState<GithubMember | null>(null)
  const [primaryRole, setPrimaryRole] = useState('')
  const [verifierRole, setVerifierRole] = useState('')
  const draftTarget = useRef<number | undefined>(undefined)
  const remote = github?.remote_search === true
  const pendingSearch = remote && query.trim() !== github.query
  const adminCount = adminCountOf(github)
  const writable = (action: BusinessAction) => !businessRestriction(session, action) && detail.ready &&
    !change.busy && (tab !== 'github' || !pendingSearch)
  const currentRoles = parseRoles(editing?.roles)
  const nextRoles = [primaryRole, verifierRole].filter(Boolean)
  const demotionBlocked = currentRoles.includes('admin') && !nextRoles.includes('admin') && (adminCount ?? 0) <= 1

  function loadTokens() {
    return tokenDetail.read(() => api<{ tokens: TokenRow[] }>('ops/tokens'),
      res => Array.isArray(res.tokens) && res.tokens.every(t => typeof t?.member_id === 'string' && !!readRoles(t.roles) &&
        [t.token_hint, t.participant_worker_id, t.label].every(v => v == null || typeof v === 'string')))
  }

  function loadGithub(q = query.trim(), pageNumber = 1) {
    return team.read(async () => {
      const result = await api<GithubData>(githubPath(q, pageNumber))
      return { ...result, query: q, page: pageNumber }
    }, res => Array.isArray(res.members) && validVersion(res.total) &&
      res.members.every(m => validVersion(m?.github_id) && m.github_id > 0 && typeof m.member_id === 'string' &&
        typeof m.login === 'string' && !!readRoles(m.roles)))
  }

  function refresh() {
    if (tab === 'tokens') void loadTokens()
    else void loadGithub(query.trim(), remote && !pendingSearch ? github.page : 1)
  }

  function selectTab(next: 'tokens' | 'github') {
    if (change.busy || next === tab) return
    change.clear()
    setTab(next)
    if (next === 'github') void loadGithub(query.trim(), remote && !pendingSearch ? github.page : 1)
    else void loadTokens()
  }

  useEffect(() => { void loadTokens() }, [])

  const needle = search.trim().toLowerCase()
  const filteredTokens = useMemo(() => tokens.filter(t =>
    (!activeOnly || t.active) && (!needle || [t.member_id, t.participant_worker_id, t.token_hint, t.label, ...tokenRoles(t)]
      .some(value => value?.toLowerCase().includes(needle)))), [tokens, activeOnly, needle])

  const { members: filteredMembers, pages, total, current } = useMemo(
    () => githubPage(github, query, remote ? github.page : memberPage),
    [github, query, memberPage, remote],
  )

  function goPage(next: number) {
    if (remote) void loadGithub(query.trim(), next)
    else setMemberPage(next)
  }

  const pageSize = 25
  const totalPages = Math.max(1, Math.ceil(filteredTokens.length / pageSize))
  const curPage = Math.min(page, totalPages)
  const tokenSlice = filteredTokens.slice((curPage - 1) * pageSize, curPage * pageSize)

  function changeToken(tok: TokenRow, revoke = false) {
    if (!tok.token_id || !activeDynamic(tok) || tab !== 'tokens') return
    const roles = tokenRoles(tok)
    if (!revoke && !hasVerifierRole(roles)) return
    const trusted = !roles.includes('trusted_verifier')
    const action = revoke ? 'token.revoke' : trusted ? 'token.trust' : 'token.untrust'
    if (!writable(action)) return
    const title = revoke ? '永久撤销令牌' : trusted ? '授予可信权限' : '取消可信权限'
    const tokenPath = `ops/tokens/${encodeURIComponent(tok.token_id)}`
    const valid = (row?: TokenRow) => row?.token_id === tok.token_id && row?.member_id === tok.member_id &&
      (revoke ? row.active === false && !!row.revoked_at : activeDynamic(row) && tokenRoles(row).includes('trusted_verifier') === trusted)
    change.review({
      action, title,
      target: `${tok.member_id} · ${tok.token_hint || '未提供掩码'}${tok.label ? ' · ' + tok.label : ''}`,
      preview: <p>{revoke ? '活跃 → 永久撤销。使用此令牌的脚本与验证节点将失去访问权限。如果这是最后一枚活跃 Prover 令牌，尚未进入核验的相关租约可能释放。'
        : trusted ? '未授信 → 可信。该验证节点可获得正式验证资格，实际接单状态请在验证池核对。'
          : '可信 → 未授信。该令牌将失去可信验证资格，请核对正式验证容量。'}</p>,
      before: async () => {
        const fresh = (await loadTokens())?.tokens.find(t => t.token_id === tok.token_id)
        if (!fresh || fresh.member_id !== tok.member_id || fresh.token_hint !== tok.token_hint || fresh.label !== tok.label || !activeDynamic(fresh) ||
          !sameRoles(roles, tokenRoles(fresh))) return '令牌已变化或不可用，请重新核对。'
      },
      send: () => api<TokenRow>(tokenPath + (revoke ? '/revoke' : '/trust'), revoke ? {} : { trusted }, session.csrf),
      read: loadTokens,
      receipt: row => valid(row) ? '已收到令牌状态回执' : undefined,
      matches: (_, res) => valid(res.tokens.find(t => t.token_id === tok.token_id)),
    })
  }

  function openRoleModal(m: GithubMember) {
    if (!writable('github.roles') || tab !== 'github') return
    setEditing(m)
    if (draftTarget.current === m.github_id) return
    draftTarget.current = undefined
    const roles = parseRoles(m.roles)
    setPrimaryRole(roles.find(r => PRIMARY_ROLES.includes(r)) ?? '')
    setVerifierRole(roles.find(r => VERIFIER_ROLES.includes(r)) ?? '')
  }

  function changeMember(m: GithubMember, next: string[] | null) {
    const action = next ? 'github.roles' : 'github.remove'
    if (!writable(action) || tab !== 'github' || !github || (next && !next.length)) return
    const old = parseRoles(m.roles)
    if (sameRoles(old, next ?? [])) return
    const removesAdmin = old.includes('admin') && !next?.includes('admin')
    if (removesAdmin && (adminCount ?? 0) <= 1) return
    const label = (roles: string[]) => roles.join('、') || '已停用'
    const title = !next ? '停用成员' : old.length ? '调整角色' : '恢复角色'
    const read = () => loadGithub(github.query, remote ? github.page : 1)
    const find = (rows: GithubMember[]) => rows.find(row => row.github_id === m.github_id)
    if (next) draftTarget.current = m.github_id
    setEditing(null)
    change.review({
      action,
      title, target: `@${m.login} · ${m.member_id} · #${m.github_id}`,
      preview: <>
        <strong>{label(old)} → {label(next ?? [])}</strong>
        <p>{next ? '角色变更可能使现有代理会话失效、释放租约并撤销不再获授权的令牌。恢复角色不会恢复已撤销的令牌。'
          : '将注销该成员的会话、撤销动态令牌并释放租约。已撤销的令牌不能恢复。'}</p>
      </>,
      before: async () => {
        const fresh = await read()
        const row = fresh && find(fresh.members)
        if (!row || row.member_id !== m.member_id || row.login !== m.login || !sameRoles(parseRoles(row.roles), old)) {
          return '成员或角色已变化，重新打开角色编辑可核对拟变更。'
        }
        if (removesAdmin && (adminCountOf(fresh ?? null) ?? 0) <= 1) return '无法确认另有管理员，禁止移除最后一位管理员。'
      },
      send: () => api<{ members: GithubMember[] }>('ops/github/' + (next ? 'roles' : 'remove'),
        { github_id: m.github_id, expected_roles: old, ...(next && { roles: next }) }, session.csrf),
      read,
      receipt: res => {
        if (!Array.isArray(res.members)) return
        const row = find(res.members)
        // Host returns the first 1000 bindings, including for off-page writes.
        if (row ? !readRoles(row.roles) || row.member_id !== m.member_id ||
            !sameRoles(parseRoles(row.roles), next ?? []) : res.members.length < 1000) return
        return 'Host 返回成员列表，目标为' + label(next ?? [])
      },
      matches: (_, res) => {
        const row = find(res.members)
        return !!row && row.member_id === m.member_id && sameRoles(parseRoles(row.roles), next ?? [])
      },
      done: () => { draftTarget.current = undefined },
    })
  }

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div className="wb-tabs" role="group" aria-label="成员管理视图">
            <button type="button" aria-pressed={tab === 'tokens'} disabled={change.busy} onClick={() => selectTab('tokens')}>
              <KeyRound size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
              成员令牌 {tab === 'tokens' && tokenDetail.data && `(${tokens.filter(t => t.active).length} 活跃 / ${tokens.length})`}
            </button>
            <button type="button" aria-pressed={tab === 'github'} disabled={change.busy} onClick={() => selectTab('github')}>
              <Users size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
              GitHub 团队
            </button>
          </div>
          <button type="button" className="btn sm" onClick={refresh} disabled={detail.loading || change.busy}>
            <RefreshCw size={14} className={detail.loading ? 'rotate' : ''} /> 刷新
          </button>
        </div>

        <DetailStatus source={tab === 'tokens' ? '令牌列表' : remote ? 'GitHub 服务端查询' : 'GitHub 概览缓存'}
          detail={detail} session={session} action={tab === 'tokens' ? 'token.trust' : 'github.roles'} />
        <details className="wb-guide" key={tab}>
          <summary>{tab === 'tokens' ? '授信和撤销会影响什么？' : '角色变更和停用会影响什么？'}</summary>
          <p>{tab === 'tokens'
            ? '授信影响正式验证资格，实际接单还取决于验证池状态。撤销会永久中断该令牌的访问，撤销最后一枚可解题令牌还可能释放尚未进入核验的租约。授信、取消可信和撤销需分别授权。'
            : '角色降级或停用可能注销会话、撤销动态令牌并释放租约。恢复角色不会恢复已撤销的令牌。调整角色与停用需分别授权，管理员总数未知时无法确认是否为最后一位。'}</p>
        </details>
        {change.feedback}

        {tab === 'tokens' ? (
          <div className="wb-toolbar">
            <label className="search">
              <Search size={16} />
              <input type="search" aria-label="本地筛选令牌，按成员、令牌提示或角色查找"
                placeholder="本地筛选成员 / 令牌提示 / 角色" value={search}
                onChange={e => { setSearch(e.target.value); setPage(1) }} />
            </label>
            <label className="wb-check">
              <input type="checkbox" checked={activeOnly} onChange={e => { setActiveOnly(e.target.checked); setPage(1) }} />
              仅显示活跃令牌
            </label>
            {tokenDetail.data && <span className="subtle" role="status">匹配 {filteredTokens.length} 条 · 静态令牌仅供查看</span>}
          </div>
        ) : (
          <>
            <form className="wb-toolbar" role="search" aria-label="GitHub 团队"
              onSubmit={e => {
                e.preventDefault()
                if (remote && !team.loading && !change.busy) void loadGithub()
              }}>
              <label className="search">
                <Search size={16} />
                <input type="search" aria-label="查找 GitHub 成员，按成员 ID、登录名或 GitHub 编号查找"
                  placeholder="成员 ID / @login / #github_id" value={query} maxLength={128}
                  disabled={change.busy || (!github && team.loading)}
                  onChange={e => { setQuery(e.target.value); setMemberPage(1) }} />
              </label>
              {remote && (
                <button type="submit" className="btn sm" disabled={team.loading || change.busy}>服务端搜索</button>
              )}
              {query && <button type="button" className="btn sm" disabled={team.loading || change.busy}
                onClick={() => { setQuery(''); setMemberPage(1); if (remote) void loadGithub('') }}>清空</button>}
              {github && <span className="subtle" role="status">
                {remote ? pendingSearch ? '关键词已改，请搜索后查看结果' : '服务端搜索' :
                  github.remote_search !== false ? '未返回成员数据，无法确认是否接入' :
                    github.members.length >= 1000 ? '仅筛选概览前 1000 人，可能还有其他成员' : '本地筛选已加载成员'}
                {!pendingSearch && github.remote_search != null && ` · 匹配 ${total} 人`}
                {adminCount != null && ` · 全队管理员 ${adminCount} 人`}
              </span>}
            </form>
          </>
        )}

        {!detail.data ? (
          detail.loading && <div className="empty" role="status">正在读取…</div>
        ) : tab === 'tokens' ? (
          tokenSlice.length ? (
            <>
              <div className="table-scroll">
                <table className="data-table" aria-label="成员令牌">
                  <thead>
                    <tr>
                      <th>成员 / 令牌</th>
                      <th>角色</th>
                      <th>状态</th>
                      <th>最近使用 / 创建</th>
                      <th style={{ textAlign: 'right' }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokenSlice.map((t, i) => {
                      const isStatic = t.token_id === null || t.source === 'static'
                      const roles = tokenRoles(t)
                      const isTrusted = roles.includes('trusted_verifier')
                      const disabled = !activeDynamic(t)
                      return (
                        <tr key={t.token_id ?? `static-${t.member_id}-${i}`}>
                          <td>
                            <strong>{t.member_id}</strong>
                            {t.label && <span className="wb-cell-sub">{t.label}</span>}
                            {t.token_hint && <span className="wb-cell-sub"><code>{t.token_hint}</code></span>}
                          </td>
                          <td>
                            <div className="wb-tags">
                              {roles.map((r) => (
                                <span
                                  key={r}
                                  className={`tag ${r === 'admin' ? 'bad' : r === 'trusted_verifier' ? 'ok' : ''}`}
                                >
                                  {r}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td>
                            <div className="wb-tags">
                              <span className={`tag ${t.active && !t.revoked_at ? 'ok' : ''}`}>
                                {t.revoked_at ? '已撤销' : t.active === true ? '活跃' : t.active === false ? '未激活或已过期' : '未知'}
                              </span>
                              {isStatic && <span className="tag">静态</span>}
                            </div>
                          </td>
                          <td className="numeric">
                            {fmtTime(t.last_used_at)}
                            <span className="wb-cell-sub">创建 {fmtTime(t.created_at)}</span>
                          </td>
                          <td>
                            <div className="wb-actions">
                              {hasVerifierRole(roles) && (
                                <button
                                  type="button"
                                  className="btn sm"
                                  disabled={disabled || !writable(isTrusted ? 'token.untrust' : 'token.trust')}
                                  onClick={() => changeToken(t)}
                                >
                                  {isTrusted ? '取消可信' : '设为可信'}
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn sm danger"
                                disabled={disabled || !writable('token.revoke')}
                                onClick={() => changeToken(t, true)}
                              >
                                撤销
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="row" style={{ marginTop: 14 }}>
                  <span className="subtle" style={{ marginRight: 'auto' }}>
                    第 {curPage} / {totalPages} 页（共 {filteredTokens.length} 条）
                  </span>
                  <button type="button" className="btn sm" disabled={curPage <= 1} onClick={() => setPage((p) => p - 1)}>
                    上一页
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={curPage >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    下一页
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="empty">{tokens.length ? '已加载令牌中没有匹配项' : '本次读取未返回成员令牌'}</div>
          )
        ) : pendingSearch ? null : filteredMembers.length ? (
          <div className="table-scroll">
            <table className="data-table" aria-label="GitHub 团队成员">
              <thead>
                <tr>
                  <th>成员 ID</th>
                  <th>GitHub 账号</th>
                  <th>当前角色</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredMembers.map((m) => {
                  const roles = parseRoles(m.roles)
                  const blocked = roles.includes('admin') && (adminCount ?? 0) <= 1
                  return (
                    <tr key={m.github_id}>
                      <td><strong>{m.member_id}</strong></td>
                      <td>
                        @{m.login} <span className="subtle">#{m.github_id}</span>
                      </td>
                      <td>
                        <div className="wb-tags">
                          {roles.length ? (
                            roles.map((r) => (
                              <span key={r} className={`tag ${r === 'admin' ? 'bad' : 'ok'}`}>
                                {r}
                              </span>
                            ))
                          ) : (
                            <span className="tag">已停用</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="wb-actions">
                          <button
                            type="button"
                            className="btn sm"
                            disabled={!writable('github.roles')}
                            onClick={() => openRoleModal(m)}
                          >
                            {roles.length ? '调整角色' : '恢复角色'}
                          </button>
                          {roles.length > 0 && (
                            <button
                              type="button"
                              className="btn sm danger"
                              disabled={!writable('github.remove') || blocked}
                              onClick={() => changeMember(m, null)}
                            >
                              停用成员
                            </button>
                          )}
                          {blocked && <span className="subtle">{adminCount == null ? '管理员总数未知' : '最后一位管理员'}</span>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">{github?.remote_search == null ? '当前概览未提供 GitHub 团队信息' :
            total > 0 ? '本页已无成员，请返回上一页' : query.trim() ? '当前查询未命中成员' : '本次读取没有返回团队成员'}</div>
        )}
        {tab === 'github' && !pendingSearch && (pages > 1 || current > 1) && (
          <div className="row wb-pager" role="group" aria-label="GitHub 成员分页">
            <span className="subtle" role="status">第 {current} / {pages} 页</span>
            <button type="button" className="btn sm" disabled={team.loading || change.busy || current <= 1} onClick={() => goPage(1)}>首页</button>
            <button type="button" className="btn sm" disabled={team.loading || change.busy || current <= 1} onClick={() => goPage(current - 1)}>上一页</button>
            <button type="button" className="btn sm" disabled={team.loading || change.busy || current >= pages} onClick={() => goPage(current + 1)}>下一页</button>
          </div>
        )}
      </section>

      {editing && (
        <ModalDialog title={`调整角色 · ${editing.member_id} (@${editing.login})`} onClose={() => setEditing(null)}>
          <form className="stack" onSubmit={e => { e.preventDefault(); changeMember(editing, nextRoles) }}>
            <div className="subtle">当前角色 {currentRoles.join('、') || '已停用'}
              {draftTarget.current === editing.github_id && ' · 已保留上次拟变更，请重新核对'}
            </div>
            <label className="wb-field">
              <span>主角色</span>
              <select value={primaryRole} onChange={(e) => setPrimaryRole(e.target.value)}>
                <option value="">（无）</option>
                {PRIMARY_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <label className="wb-field">
              <span>验证算力角色</span>
              <select value={verifierRole} onChange={(e) => setVerifierRole(e.target.value)}>
                <option value="">（无）</option>
                {VERIFIER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <div className="row">
              <button type="button" className="btn" onClick={() => setEditing(null)}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={!writable('github.roles') || !nextRoles.length || demotionBlocked || sameRoles(currentRoles, nextRoles)}>
                预览角色变更
              </button>
            </div>
            {!nextRoles.length && <span className="subtle">至少保留一项角色。停用成员请使用列表中的停用操作。</span>}
            {demotionBlocked && <div role="alert" className="wb-sub-banner">{adminCount == null ? '管理员总数未知，无法移除管理员角色。' : '禁止移除最后一位管理员。'}</div>}
          </form>
        </ModalDialog>
      )}
    </div>
  )
}

/* =========================== 4. 节点归属更正 =========================== */

const MEMBER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
const HARNESS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/+\-]{0,63}$/

function previewMember(value: string): string | null {
  const parts = value.split(':')
  if (parts.length > 2 || !MEMBER_ID_RE.test(parts[0])) return null
  if (parts.length === 2 && !HARNESS_RE.test(parts[1])) return null
  return parts[0]
}

export function AttributionPage(props: PageProps) {
  const { session, onAuthLost } = props
  const [nodeId, setNodeId] = useState('')
  const detail = useDetail<AdminNodeDetail>(onAuthLost)
  const change = useChange(props)
  const target = nodeId.trim()
  const node = detail.data?.node_id === target ? detail.data : null
  const canRead = session.mode === 'live' && validSegment(target) && !change.busy && !detail.loading
  const [contributor, setContributor] = useState('')
  const [reason, setReason] = useState('')
  const localPreview = !!businessRestriction(session, 'node.contributor')
  const editable = node?.status === 'VERIFIED' || node?.status === 'DECOMPOSED'
  const canEdit = editable && detail.ready && !change.busy
  const cleanName = contributor.trim()
  const member = previewMember(cleanName)
  const cleanReason = reason.trim()
  const canPreview = canEdit && !!member && !!cleanReason && cleanName !== node?.contributor

  function editTarget(value: string) {
    if (value.trim() !== target) {
      detail.clear()
      change.clear()
      setContributor('')
      setReason('')
    }
    setNodeId(value)
  }

  function lookup() {
    return detail.read(() => api<AdminNodeDetail>(`ops/nodes/${encodeURIComponent(target)}`),
      row => validNode(row, target))
  }

  function reviewCorrection() {
    if (!node || !canPreview) return
    change.review({
      action: 'node.contributor',
      title: '更正节点归属',
      target: `${node.task_id} · ${node.node_id} · ${node.status}`,
      preview: <>
        <dl className="wb-kv">
          <dt>贡献者</dt><dd>{node.contributor ?? '未归属'} → <strong>{cleanName}</strong></dd>
          <dt>排行榜成员</dt><dd>{node.canonical_member ?? '未归属'} → <strong>{member}</strong></dd>
          <dt>更正原因</dt><dd className="wb-preview">{cleanReason}</dd>
        </dl>
        <p>更正会影响排行榜贡献与结算权重。请核实原作者和代交依据，当前归属记录无法证明原作者身份。</p>
      </>,
      before: async () => {
        const latest = await lookup()
        if (!latest || !sameAttribution(node, latest)) return '节点状态、归属或审计记录已变化，或无法读取。请重新核对。'
      },
      send: () => api<CorrectionResult>(
        `ops/nodes/${encodeURIComponent(target)}/contributor`,
        { contributor: cleanName, reason: cleanReason, expected_contributor: node.contributor },
        session.csrf,
      ),
      read: lookup,
      receipt: result => correctionReceipt(result, node, cleanName),
      matches: (result, current) => matchesCorrection(result, current, cleanReason),
      done: () => {
        setContributor('')
        setReason('')
      },
    })
  }

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <h2>
            <UserCheck size={18} />
            查询与更正节点贡献归属
          </h2>
        </div>
        <p className="wb-guide">
          查询当前贡献者和最近 10 条归属变更。仅 <code>VERIFIED</code> 和 <code>DECOMPOSED</code> 状态允许更正。更正前需核实原作者和代交依据。
        </p>
        <DetailStatus source="节点归属与审计" detail={detail} session={session} action="node.contributor" />
        {session.mode === 'demo' && <p className="wb-guide">演示环境未连接 Host，无法查询真实节点。</p>}
        <form
          className="wb-toolbar"
          onSubmit={(e) => {
            e.preventDefault()
            if (canRead) void lookup()
          }}
        >
          <label className="search" style={{ flex: '1 1 320px' }}>
            <Search size={16} />
            <input
              type="text"
              required
              aria-label="完整节点 ID"
              maxLength={128}
              disabled={change.busy}
              placeholder="输入完整 node_id"
              value={nodeId}
              onChange={(e) => editTarget(e.target.value)}
            />
          </label>
          <button type="submit" className="btn primary" disabled={!canRead}>
            {detail.loading ? '查询中…' : '查询节点'}
          </button>
        </form>
        {target && !validSegment(target) && <div role="alert" className="wb-sub-banner">请核对完整节点 ID，不能包含空格、斜杠或连续两个点。</div>}
        {change.feedback}
      </section>

      {node && (
        <>
          <div className="grid-two">
            <section className="panel">
              <div className="panel-head">
                <h2>当前归属</h2>
                <span className={`tag ${editable ? 'ok' : ''}`}>{node.status}</span>
              </div>
              <dl className="wb-kv">
                <dt>节点 ID</dt>
                <dd><code>{node.node_id}</code></dd>
                <dt>任务 ID</dt>
                <dd><code>{node.task_id}</code></dd>
                <dt>难度</dt>
                <dd>{node.difficulty}</dd>
                <dt>当前贡献者</dt>
                <dd><strong>{node.contributor ?? '未归属'}</strong></dd>
                <dt>排行榜成员</dt>
                <dd>{node.canonical_member ?? '未归属'}</dd>
              </dl>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2>{localPreview ? '预览归属变化' : '更正归属'}</h2>
              </div>
              {localPreview && <p className="wb-guide">仅在本页预览，不会提交。切换节点或离开页面会清空填写内容。</p>}
              {!editable && (
                <div className="wb-sub-banner" style={{ marginBottom: 12 }}>
                  当前状态为 {node.status}，仅 VERIFIED / DECOMPOSED 允许更正归属。
                </div>
              )}
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  reviewCorrection()
                }}
              >
                <label className="wb-field">
                  <span>新贡献者（格式 member 或 member:harness）</span>
                  <input
                    type="text"
                    required
                    disabled={!canEdit}
                    maxLength={100}
                    value={contributor}
                    onChange={(e) => setContributor(e.target.value)}
                  />
                  <small>
                    {cleanName && !member
                      ? '格式无效：成员名 1-32 位字母数字，可选 :harness'
                      : member
                        ? `排行榜计分成员将变为：${member}`
                        : '示例：alice 或 alice:claude-code'}
                  </small>
                </label>
                <label className="wb-field">
                  <span>更正原因（必填，最多 1000 字）</span>
                  <textarea
                    required
                    maxLength={1000}
                    disabled={!canEdit}
                    placeholder="说明代交情况和核实依据"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                <div className="row">
                  <button type="submit" className="btn primary" disabled={!canPreview}>
                    预览更正
                  </button>
                </div>
              </form>
            </section>
          </div>

          <section className="panel">
            <div className="panel-head">
              <h2>
                <ShieldAlert size={18} />
                归属变更审计（最近 10 条）
              </h2>
            </div>
            {node.history?.length ? (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>审计 ID</th>
                      <th>时间</th>
                      <th>操作人</th>
                      <th>变更</th>
                      <th>原因</th>
                    </tr>
                  </thead>
                  <tbody>
                    {node.history.map((h) => (
                      <tr key={h.id}>
                        <td className="numeric">#{h.id}</td>
                        <td className="numeric">{fmtTime(h.at)}</td>
                        <td>{h.actor}</td>
                        <td>
                          {h.old_contributor ?? '未归属'} → <strong>{h.new_contributor}</strong>
                        </td>
                        <td className="wb-wrap">{h.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">该节点暂无归属变更记录</div>
            )}
          </section>
        </>
      )}

    </div>
  )
}
