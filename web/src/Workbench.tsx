import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Check,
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
import { api, errorMessage, fmtTime } from './api'
import type {
  AdminNodeDetail,
  GithubData,
  GithubMember,
  NoticeItem,
  OpsConfigData,
  Session,
  TaskItem,
  TaskProposal,
  TokenRow,
} from './types'
import './workbench.css'

type PageProps = {
  session: Session
  onAuthLost: () => void
  onRefreshAll: () => void
}

function fromDateTimeLocal(value: string): number | null {
  if (!value.trim()) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

function parseRoles(raw: string | string[] | undefined): string[] {
  if (Array.isArray(raw)) return raw.filter(Boolean)
  if (typeof raw === 'string') return raw.split(',').map((s) => s.trim()).filter(Boolean)
  return []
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
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className={large ? 'wb-modal-lg' : 'wb-modal'}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="stack">
        <div className="panel-head" style={{ marginBottom: 4 }}>
          <h2>{title}</h2>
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

type TaskFilter = 'all' | 'proposals' | 'replan' | 'dispatch' | 'paused' | 'ready'

export function TasksPage({ session, onAuthLost, onRefreshAll }: PageProps) {
  const [tasks, setTasks] = useState<TaskItem[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<TaskFilter>('all')
  const [page, setPage] = useState(1)
  const [busyId, setBusyId] = useState('')

  // Priority edit state
  const [priorityTarget, setPriorityTarget] = useState<TaskItem | null>(null)
  const [priorityDraft, setPriorityDraft] = useState('')

  // Proposals modal state
  const [proposalTask, setProposalTask] = useState<TaskItem | null>(null)
  const [proposals, setProposals] = useState<TaskProposal[]>([])
  const [propLoading, setPropLoading] = useState(false)
  const [propNote, setPropNote] = useState('')
  const [propBusy, setPropBusy] = useState('')

  const writable = session.writable && !!session.csrf

  async function loadTasks() {
    setLoading(true)
    setErr('')
    try {
      const res = await api<{ tasks: TaskItem[] }>('ops/tasks')
      setTasks(res.tasks ?? [])
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadTasks()
  }, [])

  const counts = useMemo(
    () => ({
      all: tasks.length,
      proposals: tasks.filter((t) => (t.pending_replan_proposals ?? 0) > 0).length,
      replan: tasks.filter((t) => (t.needs_replan_nodes ?? 0) > 0).length,
      dispatch: tasks.filter((t) => t.dispatch_enabled).length,
      paused: tasks.filter((t) => t.catalogue_paused || !t.dispatch_enabled).length,
      ready: tasks.filter((t) => t.solvability?.ready).length,
    }),
    [tasks],
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return tasks
      .filter((t) => {
        if (filter === 'proposals' && !(t.pending_replan_proposals > 0)) return false
        if (filter === 'replan' && !(t.needs_replan_nodes > 0)) return false
        if (filter === 'dispatch' && !t.dispatch_enabled) return false
        if (filter === 'paused' && !t.catalogue_paused && t.dispatch_enabled) return false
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
  }, [tasks, search, filter])

  const pageSize = 25
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const curPage = Math.min(page, totalPages)
  const slice = filtered.slice((curPage - 1) * pageSize, curPage * pageSize)

  async function updatePolicy(task: TaskItem, body: Record<string, unknown>, msg: string) {
    if (!writable || busyId) return
    setBusyId(task.task_id)
    setErr('')
    setOk('')
    try {
      const updated = await api<Partial<TaskItem>>(
        `ops/tasks/${encodeURIComponent(task.task_id)}/policy`,
        body,
        session.csrf,
      )
      setTasks((prev) => prev.map((t) => (t.task_id === task.task_id ? { ...t, ...updated } : t)))
      setOk(`${task.task_id}：${msg}`)
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusyId('')
    }
  }

  async function openProposals(task: TaskItem) {
    setProposalTask(task)
    setProposals([])
    setPropNote('')
    setPropLoading(true)
    setErr('')
    try {
      const res = await api<{ proposals?: TaskProposal[] }>(
        `ops/tasks/${encodeURIComponent(task.task_id)}/proposals?status=PENDING`,
      )
      setProposals(Array.isArray(res.proposals) ? res.proposals : [])
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setPropLoading(false)
    }
  }

  async function reviewProposal(p: TaskProposal, decision: 'approve' | 'reject') {
    if (!proposalTask || !writable || propBusy) return
    setPropBusy(p.proposal_id)
    setErr('')
    setOk('')
    try {
      await api(
        `ops/tasks/${encodeURIComponent(proposalTask.task_id)}/proposals/${encodeURIComponent(p.proposal_id)}/review`,
        { decision, review_note: propNote.trim() || (decision === 'approve' ? '控制台批准' : '控制台驳回') },
        session.csrf,
      )
      setOk(`提案 ${p.proposal_id} 已${decision === 'approve' ? '批准' : '驳回'}`)
      setProposals((prev) => prev.filter((x) => x.proposal_id !== p.proposal_id))
      void loadTasks()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setPropBusy('')
    }
  }

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <h2>
            <ListChecks size={18} />
            任务调度与重拆提案
            <span className="tag">{filtered.length} / {tasks.length}</span>
          </h2>
          <button type="button" className="btn sm" onClick={() => void loadTasks()} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'rotate' : ''} /> 刷新任务
          </button>
        </div>

        {err && <div className="wb-sub-banner" role="alert" style={{ marginBottom: 12 }}>{err}</div>}
        {ok && <div className="wb-sub-banner ok" role="status" style={{ marginBottom: 12 }}>{ok}</div>}

        <div className="wb-toolbar">
          <label className="search">
            <Search size={16} />
            <input
              type="search"
              placeholder="搜索任务 ID / 模块 / Owner / 标签"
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

        {loading && !tasks.length ? (
          <div className="empty">正在加载任务列表…</div>
        ) : slice.length ? (
          <>
            <div className="table-scroll">
              <table className="data-table">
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
                    const busy = busyId === t.task_id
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
                            <span className={`tag ${t.dispatch_enabled ? 'ok' : 'bad'}`}>
                              {t.dispatch_enabled ? '调度开启' : '调度暂停'}
                            </span>
                            {t.catalogue_paused && <span className="tag">目录暂停</span>}
                            {t.solvability?.ready && <span className="tag ok">可解</span>}
                          </div>
                        </td>
                        <td className="numeric">{t.priority}</td>
                        <td className="numeric">
                          {t.verified_leaves} / {t.total_leaves}
                          <span className="wb-cell-sub">
                            开放 {t.open_nodes} · 租约 {t.leased_nodes}
                          </span>
                        </td>
                        <td className="numeric">
                          <div className="wb-tags">
                            {t.needs_replan_nodes > 0 && <span className="tag bad">重拆 {t.needs_replan_nodes}</span>}
                            {t.pending_replan_proposals > 0 ? (
                              <button
                                type="button"
                                className="btn sm primary"
                                onClick={() => void openProposals(t)}
                              >
                                <GitPullRequest size={13} /> 审批 ({t.pending_replan_proposals})
                              </button>
                            ) : (
                              <span className="subtle">0</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="wb-actions">
                            <button
                              type="button"
                              className="btn sm"
                              disabled={!writable || busy}
                              onClick={() =>
                                void updatePolicy(
                                  t,
                                  { dispatch_enabled: !t.dispatch_enabled },
                                  t.dispatch_enabled ? '已暂停调度' : '已开启调度',
                                )
                              }
                            >
                              {t.dispatch_enabled ? '暂停调度' : '开启调度'}
                            </button>
                            <button
                              type="button"
                              className="btn sm"
                              disabled={!writable || busy}
                              onClick={() =>
                                void updatePolicy(
                                  t,
                                  { catalogue_paused: !t.catalogue_paused },
                                  t.catalogue_paused ? '已恢复目录' : '已暂停目录',
                                )
                              }
                            >
                              {t.catalogue_paused ? '恢复目录' : '暂停目录'}
                            </button>
                            <button
                              type="button"
                              className="btn sm"
                              disabled={!writable || busy}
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
                  第 {curPage} / {totalPages} 页（共 {filtered.length} 条）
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
          <div className="empty">没有匹配的任务</div>
        )}
      </section>

      {priorityTarget && (
        <ModalDialog title={`调整优先级 · ${priorityTarget.task_id}`} onClose={() => setPriorityTarget(null)}>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault()
              const n = Number(priorityDraft)
              if (!Number.isInteger(n) || n < 0 || n > 1000) return
              const target = priorityTarget
              setPriorityTarget(null)
              await updatePolicy(target, { priority: n }, `优先级已设为 ${n}`)
            }}
          >
            <label className="wb-field">
              <span>优先级（0 - 1000，数值越大越优先）</span>
              <input
                type="number"
                min={0}
                max={1000}
                required
                value={priorityDraft}
                onChange={(e) => setPriorityDraft(e.target.value)}
              />
            </label>
            <div className="row">
              <button type="button" className="btn" onClick={() => setPriorityTarget(null)}>
                取消
              </button>
              <button type="submit" className="btn primary">
                保存优先级
              </button>
            </div>
          </form>
        </ModalDialog>
      )}

      {proposalTask && (
        <ModalDialog title={`待审批重拆提案 · ${proposalTask.task_id}`} large onClose={() => setProposalTask(null)}>
          <label className="wb-field">
            <span>审批备注（可选，将随批准/驳回提交至 Host）</span>
            <input
              type="text"
              placeholder="例如：拆分粒度合理，批准执行"
              value={propNote}
              onChange={(e) => setPropNote(e.target.value)}
            />
          </label>
          {propLoading ? (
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
                    <div className="wb-actions">
                      <button
                        type="button"
                        className="btn sm primary"
                        disabled={!writable || propBusy === p.proposal_id}
                        onClick={() => void reviewProposal(p, 'approve')}
                      >
                        <Check size={13} /> 批准
                      </button>
                      <button
                        type="button"
                        className="btn sm danger"
                        disabled={!writable || propBusy === p.proposal_id}
                        onClick={() => void reviewProposal(p, 'reject')}
                      >
                        驳回
                      </button>
                    </div>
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

export function ConfigPage({ session, onAuthLost, onRefreshAll }: PageProps) {
  const [data, setData] = useState<OpsConfigData | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')
  const [busy, setBusy] = useState(false)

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
  const reqKeyRef = useRef('')

  const writable = session.writable && !!session.csrf
  const scheduling = action !== 'inform'

  useEffect(() => {
    if (scheduling && audience !== 'agent') setAudience('agent')
    if (audience !== 'human' && isPublic) setIsPublic(false)
  }, [scheduling, audience, isPublic])

  async function loadConfig() {
    setLoading(true)
    setErr('')
    try {
      setData(await api<OpsConfigData>('ops/config'))
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadConfig()
  }, [])

  const mergedNotices = useMemo(() => {
    const byId = new Map<number, NoticeItem>()
    for (const n of data?.broadcast_notices ?? []) {
      if (typeof n.id === 'number') byId.set(n.id, n)
    }
    for (const n of data?.site_notices ?? []) {
      if (typeof n.id === 'number' && !byId.has(n.id)) byId.set(n.id, { action: 'inform', ...n })
    }
    return [...byId.values()].sort((a, b) => b.id - a.id)
  }, [data])

  async function publishNotice(e: FormEvent) {
    e.preventDefault()
    if (!writable || busy) return
    const text = body.trim()
    if (!text) return
    if (action === 'focus' && !taskId.trim()) {
      setErr('focus 模式必须填写目标任务 ID')
      return
    }
    if (!reqKeyRef.current) reqKeyRef.current = `ops-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    setBusy(true)
    setErr('')
    setOk('')
    try {
      await api(
        'ops/notices',
        {
          audience,
          public: audience === 'human' ? isPublic : false,
          level,
          action,
          task_id: action === 'focus' ? taskId.trim() : null,
          starts_at: fromDateTimeLocal(startsAt),
          expires_at: fromDateTimeLocal(expiresAt),
          deadline: action === 'focus' || action === 'pause' ? fromDateTimeLocal(deadline) : null,
          body: text,
          request_key: reqKeyRef.current,
        },
        session.csrf,
      )
      reqKeyRef.current = ''
      setBody('')
      setTaskId('')
      setStartsAt('')
      setExpiresAt('')
      setDeadline('')
      setAction('inform')
      setOk('公告 / 调度广播已发布')
      await loadConfig()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function revokeNotice(id: number) {
    if (!writable || busy) return
    if (!window.confirm(`确认撤销公告 #${id}？撤销后成员与访客将不再看到。`)) return
    setBusy(true)
    setErr('')
    setOk('')
    try {
      await api('ops/notices/revoke', { notice_id: id }, session.csrf)
      setOk(`公告 #${id} 已撤销`)
      await loadConfig()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function saveSetting(key: string, expected: unknown, value: unknown) {
    if (!writable || busy) return
    setBusy(true)
    setErr('')
    setOk('')
    try {
      await api('ops/settings', { key, expected, value }, session.csrf)
      setOk(`设置 ${SETTING_LABELS[key] || key} 已更新`)
      await loadConfig()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
      await loadConfig()
    } finally {
      setBusy(false)
    }
  }

  async function reloadTiers() {
    if (!writable || busy) return
    setBusy(true)
    setErr('')
    setOk('')
    try {
      await api('ops/model-tiers/reload', {}, session.csrf)
      setOk('模型分层配置已触发热重载')
      await loadConfig()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const settingEntries = Object.entries(data?.settings ?? {}).filter(
    ([, v]) => v && typeof v === 'object' && 'value' in v && 'startup' in v,
  )

  return (
    <div className="stack">
      {err && <div className="wb-sub-banner" role="alert">{err}</div>}
      {ok && <div className="wb-sub-banner ok" role="status">{ok}</div>}

      <section className="panel">
        <div className="panel-head">
          <h2>
            <Megaphone size={18} />
            站点公告与智能体调度广播
          </h2>
          <div className="row">
            {data?.schedule && (
              <span className="tag ok">
                当前调度：{data.schedule.mode} · 代次 #{data.schedule.generation}
                {data.schedule.task_id ? ` · ${data.schedule.task_id}` : ''}
              </span>
            )}
            <button type="button" className="btn sm" onClick={() => void loadConfig()} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'rotate' : ''} /> 刷新
            </button>
          </div>
        </div>

        <form className="wb-form-grid" onSubmit={(e) => void publishNotice(e)}>
          <label className="wb-field">
            <span>受众</span>
            <select
              value={audience}
              disabled={scheduling || !writable}
              onChange={(e) => {
                reqKeyRef.current = ''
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
              disabled={!writable}
              onChange={(e) => {
                reqKeyRef.current = ''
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
              disabled={!writable}
              onChange={(e) => {
                reqKeyRef.current = ''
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
              placeholder="例如 task-xxx"
              disabled={action !== 'focus' || !writable}
              required={action === 'focus'}
              value={taskId}
              onChange={(e) => {
                reqKeyRef.current = ''
                setTaskId(e.target.value)
              }}
            />
          </label>
          <label className="wb-field">
            <span>生效时间（可选）</span>
            <input
              type="datetime-local"
              disabled={!writable}
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </label>
          <label className="wb-field">
            <span>{action === 'focus' || action === 'pause' ? '交接截止 / 过期时间（可选）' : '过期时间（可选）'}</span>
            <input
              type="datetime-local"
              disabled={!writable}
              value={action === 'focus' || action === 'pause' ? deadline : expiresAt}
              onChange={(e) =>
                action === 'focus' || action === 'pause' ? setDeadline(e.target.value) : setExpiresAt(e.target.value)
              }
            />
          </label>
          <div className="wide">
            <label className="wb-check">
              <input
                type="checkbox"
                checked={isPublic}
                disabled={audience !== 'human' || !writable}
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
              disabled={!writable}
              placeholder="输入向成员或智能体发布的公告/调度说明…"
              value={body}
              onChange={(e) => {
                reqKeyRef.current = ''
                setBody(e.target.value)
              }}
            />
          </label>
          <div className="wide row">
            <button type="submit" className="btn primary" disabled={!writable || busy || !body.trim()}>
              {busy ? '提交中…' : '发布公告'}
            </button>
          </div>
        </form>

        <div className="table-scroll" style={{ marginTop: 20 }}>
          <table className="data-table">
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
                const isInform = (n.action ?? 'inform') === 'inform'
                const canRevoke = isInform && !revoked && !expired
                return (
                  <tr key={n.id}>
                    <td className="numeric">#{n.id}</td>
                    <td>
                      <div className="wb-tags">
                        <span className={`tag ${n.level === 'critical' ? 'bad' : 'ok'}`}>{n.level || 'info'}</span>
                        <span className="tag">{n.audience === 'agent' ? '智能体' : '成员'}</span>
                        <code className="subtle">{n.action || 'inform'}</code>
                      </div>
                    </td>
                    <td className="wb-wrap">
                      {n.body}
                      <span className="wb-cell-sub">生效 {fmtTime(n.starts_at || n.created_at)}</span>
                    </td>
                    <td className="numeric">
                      {n.delivered != null && n.acknowledged != null ? `${n.delivered} / ${n.acknowledged}` : '—'}
                    </td>
                    <td>
                      <span className={`tag ${revoked || expired ? '' : 'ok'}`}>
                        {revoked ? '已撤销' : expired ? '已过期' : '生效中'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="btn sm danger"
                        disabled={!writable || !canRevoke || busy}
                        onClick={() => void revokeNotice(n.id)}
                      >
                        撤销
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!mergedNotices.length && <div className="empty">暂无公告记录</div>}
        </div>
      </section>

      <div className="grid-two">
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Settings2 size={18} />
              运行时设置（CAS 版本锁）
            </h2>
            <span className="tag">{data?.persistent ? '持久化生效' : '本次运行生效'}</span>
          </div>
          {settingEntries.length ? (
            <div className="stack">
              {settingEntries.map(([key, entry]) => {
                const isBool = typeof entry.value === 'boolean' || typeof entry.startup === 'boolean'
                const expected = typeof entry.version === 'number' ? entry.version : entry.value
                return (
                  <div className="wb-setting-card" key={key}>
                    <div className="wb-setting-head">
                      <div>
                        <strong>{SETTING_LABELS[key] || key}</strong>
                        <span className="wb-cell-sub">
                          <code>{key}</code> · 版本 v{entry.version ?? '—'} · 启动默认 {String(entry.startup)}
                          {entry.overridden ? '（已覆盖）' : ''}
                        </span>
                      </div>
                      <span className={`tag ${entry.value ? 'ok' : ''}`}>{String(entry.value)}</span>
                    </div>
                    <div className="wb-actions">
                      {isBool && (
                        <button
                          type="button"
                          className="btn sm primary"
                          disabled={!writable || busy}
                          onClick={() => void saveSetting(key, expected, !entry.value)}
                        >
                          切换为 {entry.value ? '关闭' : '开启'}
                        </button>
                      )}
                      {entry.overridden && (
                        <button
                          type="button"
                          className="btn sm"
                          disabled={!writable || busy}
                          onClick={() => void saveSetting(key, expected, null)}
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
                    版本 v{data.tier_reload.version ?? '—'} · 全局规则 {data.tier_reload.global_rule_count ?? 0} ·
                    成员规则 {data.tier_reload.member_rule_count ?? 0}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  disabled={!writable || busy || data.tier_reload.supported === false}
                  onClick={() => void reloadTiers()}
                >
                  热重载分层
                </button>
              </div>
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
            <span className="tag">{data?.deployment.length ?? 0} 项</span>
          </div>
          {data?.deployment.length ? (
            <div className="table-scroll">
              <table className="data-table">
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
    </div>
  )
}

/* =========================== 3. 成员与令牌 =========================== */

const PRIMARY_ROLES = ['prover', 'planner', 'admin']
const VERIFIER_ROLES = ['verifier', 'draft_verifier', 'trusted_verifier']

export function AccessPage({ session, onAuthLost, onRefreshAll }: PageProps) {
  const [tab, setTab] = useState<'tokens' | 'github'>('tokens')
  const [tokens, setTokens] = useState<TokenRow[]>([])
  const [github, setGithub] = useState<GithubData | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')
  const [search, setSearch] = useState('')
  const [activeOnly, setActiveOnly] = useState(true)
  const [page, setPage] = useState(1)
  const [busyKey, setBusyKey] = useState('')

  // GitHub role modal
  const [editing, setEditing] = useState<GithubMember | null>(null)
  const [primaryRole, setPrimaryRole] = useState('')
  const [verifierRole, setVerifierRole] = useState('')

  const writable = session.writable && !!session.csrf

  async function loadAll() {
    setLoading(true)
    setErr('')
    try {
      const [tokRes, ghRes] = await Promise.all([
        api<{ tokens: TokenRow[] }>('ops/tokens'),
        api<GithubData>('ops/github'),
      ])
      setTokens(tokRes.tokens ?? [])
      setGithub(ghRes)
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAll()
  }, [])

  const needle = search.trim().toLowerCase()

  const filteredTokens = useMemo(
    () =>
      tokens.filter((t) => {
        if (activeOnly && !t.active) return false
        if (!needle) return true
        return (
          t.member_id.toLowerCase().includes(needle) ||
          (t.participant_worker_id ?? '').toLowerCase().includes(needle) ||
          (t.token_hint ?? '').toLowerCase().includes(needle) ||
          (t.label ?? '').toLowerCase().includes(needle) ||
          (t.roles ?? []).some((r) => r.toLowerCase().includes(needle))
        )
      }),
    [tokens, activeOnly, needle],
  )

  const ghMembers = github?.members ?? []
  const adminCount = useMemo(
    () =>
      github?.admin_count ??
      ghMembers.filter((m) => parseRoles(m.roles).includes('admin')).length,
    [github, ghMembers],
  )
  const filteredMembers = useMemo(
    () =>
      ghMembers.filter(
        (m) =>
          !needle ||
          m.member_id.toLowerCase().includes(needle) ||
          ('@' + m.login.toLowerCase()).includes(needle) ||
          ('#' + m.github_id).includes(needle),
      ),
    [ghMembers, needle],
  )

  const pageSize = 25
  const totalPages = Math.max(1, Math.ceil(filteredTokens.length / pageSize))
  const curPage = Math.min(page, totalPages)
  const tokenSlice = filteredTokens.slice((curPage - 1) * pageSize, curPage * pageSize)

  async function toggleTrust(tok: TokenRow) {
    if (!tok.token_id || !writable || busyKey) return
    const nextTrusted = !tok.roles.includes('trusted_verifier')
    setBusyKey(tok.token_id)
    setErr('')
    setOk('')
    try {
      await api(`ops/tokens/${encodeURIComponent(tok.token_id)}/trust`, { trusted: nextTrusted }, session.csrf)
      setOk(`已${nextTrusted ? '授予' : '取消'} ${tok.member_id} 的可信算力权限`)
      await loadAll()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusyKey('')
    }
  }

  async function revokeToken(tok: TokenRow) {
    if (!tok.token_id || !writable || busyKey) return
    if (!window.confirm(`确认永久撤销 ${tok.member_id} 的令牌（${tok.token_hint || tok.token_id}）？撤销后不可恢复。`)) {
      return
    }
    setBusyKey(tok.token_id)
    setErr('')
    setOk('')
    try {
      await api(`ops/tokens/${encodeURIComponent(tok.token_id)}/revoke`, {}, session.csrf)
      setOk(`已撤销 ${tok.member_id} 的令牌`)
      await loadAll()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusyKey('')
    }
  }

  function openRoleModal(m: GithubMember) {
    const roles = parseRoles(m.roles)
    setEditing(m)
    setPrimaryRole(roles.find((r) => PRIMARY_ROLES.includes(r)) ?? '')
    setVerifierRole(roles.find((r) => VERIFIER_ROLES.includes(r)) ?? '')
  }

  async function saveRoles(e: FormEvent) {
    e.preventDefault()
    if (!editing || !writable || busyKey) return
    const orig = parseRoles(editing.roles)
    const next = [primaryRole, verifierRole].filter(Boolean)
    if (!next.length) {
      setErr('请至少保留一项角色；如需停用请点「停用成员」')
      return
    }
    if (orig.includes('admin') && !next.includes('admin') && adminCount <= 1) {
      setErr('这是最后一位管理员，禁止移除其 admin 角色')
      return
    }
    setBusyKey(`gh:${editing.github_id}`)
    setErr('')
    setOk('')
    try {
      await api(
        'ops/github/roles',
        { github_id: editing.github_id, roles: next, expected_roles: orig },
        session.csrf,
      )
      setOk(`已更新 ${editing.member_id} (@${editing.login}) 的角色为 ${next.join('、')}`)
      setEditing(null)
      await loadAll()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusyKey('')
    }
  }

  async function removeMember(m: GithubMember) {
    if (!writable || busyKey) return
    const roles = parseRoles(m.roles)
    if (roles.includes('admin') && adminCount <= 1) {
      setErr('这是最后一位管理员，禁止停用')
      return
    }
    if (
      !window.confirm(
        `确认停用 @${m.login}（${m.member_id}）？将立即注销其会话、永久撤销所有令牌并释放其租约！`,
      )
    ) {
      return
    }
    setBusyKey(`rm:${m.github_id}`)
    setErr('')
    setOk('')
    try {
      await api('ops/github/remove', { github_id: m.github_id, expected_roles: roles }, session.csrf)
      setOk(`已停用成员 @${m.login} (${m.member_id})`)
      await loadAll()
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setErr(errorMessage(e))
    } finally {
      setBusyKey('')
    }
  }

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <div className="wb-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'tokens'} onClick={() => setTab('tokens')}>
              <KeyRound size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
              成员令牌 ({tokens.filter((t) => t.active).length} 活跃 / {tokens.length})
            </button>
            <button type="button" role="tab" aria-selected={tab === 'github'} onClick={() => setTab('github')}>
              <Users size={14} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
              GitHub 团队 ({ghMembers.length})
            </button>
          </div>
          <button type="button" className="btn sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'rotate' : ''} /> 刷新
          </button>
        </div>

        {err && <div className="wb-sub-banner" role="alert" style={{ marginBottom: 12 }}>{err}</div>}
        {ok && <div className="wb-sub-banner ok" role="status" style={{ marginBottom: 12 }}>{ok}</div>}

        <div className="wb-toolbar">
          <label className="search">
            <Search size={16} />
            <input
              type="search"
              placeholder={tab === 'tokens' ? '按成员 ID / 令牌提示 / 角色搜索' : '按成员 ID / @login / #github_id 搜索'}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(1)
              }}
            />
          </label>
          {tab === 'tokens' && (
            <label className="wb-check">
              <input
                type="checkbox"
                checked={activeOnly}
                onChange={(e) => {
                  setActiveOnly(e.target.checked)
                  setPage(1)
                }}
              />
              仅显示活跃令牌
            </label>
          )}
        </div>

        {tab === 'tokens' ? (
          tokenSlice.length ? (
            <>
              <div className="table-scroll">
                <table className="data-table">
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
                      const roles = t.roles?.length ? t.roles : t.role ? [t.role] : []
                      const isTrusted = roles.includes('trusted_verifier')
                      const busy = t.token_id !== null && busyKey === t.token_id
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
                              <span className={`tag ${t.active ? 'ok' : 'bad'}`}>{t.active ? '活跃' : '已撤销'}</span>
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
                                  disabled={isStatic || !t.active || !writable || busy}
                                  onClick={() => void toggleTrust(t)}
                                >
                                  {isTrusted ? '取消可信' : '设为可信'}
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn sm danger"
                                disabled={isStatic || !t.active || !writable || busy}
                                onClick={() => void revokeToken(t)}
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
            <div className="empty">没有匹配的成员令牌</div>
          )
        ) : filteredMembers.length ? (
          <div className="table-scroll">
            <table className="data-table">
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
                            disabled={!writable || !!busyKey}
                            onClick={() => openRoleModal(m)}
                          >
                            {roles.length ? '调整角色' : '恢复角色'}
                          </button>
                          {roles.length > 0 && (
                            <button
                              type="button"
                              className="btn sm danger"
                              disabled={!writable || !!busyKey}
                              onClick={() => void removeMember(m)}
                            >
                              停用成员
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">暂无匹配的 GitHub 团队成员</div>
        )}
      </section>

      {editing && (
        <ModalDialog title={`调整角色 · ${editing.member_id} (@${editing.login})`} onClose={() => setEditing(null)}>
          <form className="stack" onSubmit={(e) => void saveRoles(e)}>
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
              <button type="submit" className="btn primary" disabled={!!busyKey}>
                保存角色
              </button>
            </div>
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

export function AttributionPage({ session, onAuthLost, onRefreshAll }: PageProps) {
  const [nodeId, setNodeId] = useState('')
  const [node, setNode] = useState<AdminNodeDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [ok, setOk] = useState('')

  const [contributor, setContributor] = useState('')
  const [reason, setReason] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)

  const writable = session.writable && !!session.csrf
  const editable = node?.status === 'VERIFIED' || node?.status === 'DECOMPOSED'
  const cleanName = contributor.trim()
  const member = previewMember(cleanName)
  const cleanReason = reason.trim()
  const canSubmit = Boolean(
    writable && node && editable && member && cleanReason && cleanName !== node.contributor && !saving,
  )

  async function lookup(idToFetch?: string) {
    const target = (idToFetch ?? nodeId).trim()
    if (!target) return
    setLoading(true)
    setErr('')
    setOk('')
    try {
      const res = await api<AdminNodeDetail>(`ops/nodes/${encodeURIComponent(target)}`)
      setNode(res)
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setNode(null)
      setErr(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  async function commitCorrection() {
    if (!node || !canSubmit) return
    setSaving(true)
    setErr('')
    setOk('')
    try {
      const res = await api<{ changed: boolean; new_contributor: string; audit_id: number | null }>(
        `ops/nodes/${encodeURIComponent(node.node_id)}/contributor`,
        {
          contributor: cleanName,
          reason: cleanReason,
          expected_contributor: node.contributor,
        },
        session.csrf,
      )
      setOk(
        res.changed
          ? `归属已更正为 ${res.new_contributor}（Host 审计 ID: ${res.audit_id ?? '—'}）`
          : '归属未变化，未新增审计记录',
      )
      setContributor('')
      setReason('')
      setConfirmOpen(false)
      await lookup(node.node_id)
      onRefreshAll()
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 401) return onAuthLost()
      setConfirmOpen(false)
      setErr(errorMessage(e))
      await lookup(node.node_id)
    } finally {
      setSaving(false)
    }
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
        <p className="subtle" style={{ marginBottom: 14 }}>
          原样代交后，可将排行榜贡献与结算权重归还原作者。仅 <code>VERIFIED</code> 和 <code>DECOMPOSED</code> 状态节点允许修改，修改自带 CAS 冲突校验与 Host 审计编号。
        </p>
        <form
          className="wb-toolbar"
          onSubmit={(e) => {
            e.preventDefault()
            void lookup()
          }}
        >
          <label className="search" style={{ flex: '1 1 320px' }}>
            <Search size={16} />
            <input
              type="text"
              required
              placeholder="输入完整 node_id"
              value={nodeId}
              onChange={(e) => setNodeId(e.target.value)}
            />
          </label>
          <button type="submit" className="btn primary" disabled={loading || !nodeId.trim()}>
            {loading ? '查询中…' : '查询节点'}
          </button>
        </form>
        {err && <div className="wb-sub-banner" role="alert">{err}</div>}
        {ok && <div className="wb-sub-banner ok" role="status">{ok}</div>}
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
                <h2>更正归属</h2>
              </div>
              {!editable && (
                <div className="wb-sub-banner" style={{ marginBottom: 12 }}>
                  当前状态为 {node.status}，仅 VERIFIED / DECOMPOSED 允许更正归属。
                </div>
              )}
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (canSubmit) setConfirmOpen(true)
                }}
              >
                <label className="wb-field">
                  <span>新贡献者（格式 member 或 member:harness）</span>
                  <input
                    type="text"
                    required
                    disabled={!editable || !writable}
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
                    disabled={!editable || !writable}
                    placeholder="说明代交情况和核实依据"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                <div className="row">
                  <button type="submit" className="btn primary" disabled={!canSubmit}>
                    提交更正
                  </button>
                </div>
              </form>
            </section>
          </div>

          <section className="panel">
            <div className="panel-head">
              <h2>
                <ShieldAlert size={18} />
                历史变更审计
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

      {confirmOpen && node && (
        <ModalDialog title="确认更正节点归属" onClose={() => !saving && setConfirmOpen(false)}>
          <dl className="wb-kv">
            <dt>节点 ID</dt>
            <dd><code>{node.node_id}</code></dd>
            <dt>贡献者</dt>
            <dd>
              {node.contributor ?? '未归属'} → <strong>{cleanName}</strong>
            </dd>
            <dt>排行榜成员</dt>
            <dd>
              {node.canonical_member ?? '未归属'} → <strong>{member}</strong>
            </dd>
            <dt>原因</dt>
            <dd>{cleanReason}</dd>
          </dl>
          <div className="row">
            <button type="button" className="btn" disabled={saving} onClick={() => setConfirmOpen(false)}>
              取消
            </button>
            <button type="button" className="btn primary" disabled={saving} onClick={() => void commitCorrection()}>
              {saving ? '提交中…' : '确认更正'}
            </button>
          </div>
        </ModalDialog>
      )}
    </div>
  )
}
