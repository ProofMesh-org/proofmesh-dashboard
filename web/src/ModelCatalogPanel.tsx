import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { ListChecks, RefreshCw, Search } from 'lucide-react'
import { errorMessage, Failure, fmtTime } from './api'
import {
  canWriteModelCatalog,
  deleteModelTier,
  fetchModelCatalog,
  filterModelTiers,
  formatAuditTimestamp,
  isCatalogUnavailableError,
  isCutoverPauseError,
  isValidModelCatalogResponse,
  isValidModelTierRow,
  MODEL_TIERS,
  modelCatalogWriteNotice,
  parseModelAliases,
  saveModelTier,
  sourceLabel,
  validateModelTierDraft,
  type ModelTierCatalogResponse,
  type ModelTierRow,
} from './modelTiers'
import type { Session } from './types'

type Props = {
  session: Session
  onAuthLost: () => void
  onCatalogChanged?: () => void
}

function ConfirmDeleteDialog({
  model,
  busy,
  onCancel,
  onConfirm,
}: {
  model: ModelTierRow
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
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
      className="wb-modal"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <div className="stack">
        <div className="panel-head" style={{ marginBottom: 4 }}>
          <h2 id={labelId}>删除模型条目</h2>
          <button type="button" className="btn sm" disabled={busy} onClick={onCancel}>
            关闭
          </button>
        </div>
        <dl className="wb-kv">
          <dt>规范 model_id</dt>
          <dd><code>{model.model_id}</code></dd>
          <dt>当前档位</dt>
          <dd><span className="tag">{model.tier}</span></dd>
          <dt>条目版本</dt>
          <dd><code>{model.version}</code></dd>
          <dt>关联别名</dt>
          <dd>{model.aliases.join('、') || '—'}</dd>
        </dl>
        <p className="wb-guide" style={{ marginBottom: 0 }}>
          确认删除该模型及其全部别名？若无其他匹配规则，后续认领将回落 U 档。
        </p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn danger" disabled={busy} onClick={onConfirm}>
            {busy ? '删除中…' : '确认删除'}
          </button>
        </div>
      </div>
    </dialog>
  )
}

export function ModelCatalogPanel({ session, onAuthLost, onCatalogChanged }: Props) {
  const [data, setData] = useState<ModelTierCatalogResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [readError, setReadError] = useState('')
  const [unsupported, setUnsupported] = useState(false)
  const [receivedAt, setReceivedAt] = useState<number>()

  const [query, setQuery] = useState('')
  const [tierFilter, setTierFilter] = useState('')
  const [overrideOnly, setOverrideOnly] = useState(false)

  const [modelId, setModelId] = useState('')
  const [tier, setTier] = useState('B')
  const [aliasesRaw, setAliasesRaw] = useState('')
  const [editing, setEditing] = useState<ModelTierRow | null>(null)
  const [pendingDelete, setPendingDelete] = useState<ModelTierRow | null>(null)

  const [writing, setWriting] = useState(false)
  const [cutoverPaused, setCutoverPaused] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null)

  const loadSeq = useRef(0)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      loadSeq.current += 1
    }
  }, [])

  const canWrite = canWriteModelCatalog(session)
  const writeNotice = modelCatalogWriteNotice(session)
  const ready = data !== null && !readError && !unsupported
  const models = ready ? data.models : undefined
  const audit = ready && Array.isArray(data.audit) ? data.audit : null

  const existingIds = useMemo(() => new Set((models ?? []).map((row) => row.model_id)), [models])
  const versionById = useMemo(
    () => new Map((models ?? []).map((row) => [row.model_id, row.version])),
    [models],
  )
  const hasSource = useMemo(
    () => (models ?? []).some((row) => typeof row.source === 'string' && row.source.trim().length > 0),
    [models],
  )
  const visible = useMemo(
    () => (models ? filterModelTiers(models, query, tierFilter, overrideOnly, hasSource) : undefined),
    [models, query, tierFilter, overrideOnly, hasSource],
  )

  const stale = Boolean(editing && models && versionById.get(editing.model_id) !== editing.version)
  const writeDisabled = !canWrite || writing || loading || !ready || cutoverPaused

  async function load(clearPause = false): Promise<ModelTierCatalogResponse | null> {
    const seq = ++loadSeq.current
    setLoading(true)
    if (clearPause) {
      setCutoverPaused(false)
      setFeedback(null)
    }
    try {
      const payload = await fetchModelCatalog()
      if (!active.current || seq !== loadSeq.current) return null
      if (!isValidModelCatalogResponse(payload)) {
        setData(null)
        setReceivedAt(undefined)
        setUnsupported(false)
        setReadError('响应缺少必要字段，请重新读取')
        return null
      }
      setData(payload)
      setReceivedAt(Date.now() / 1000)
      setReadError('')
      setUnsupported(false)
      return payload
    } catch (err) {
      if (!active.current || seq !== loadSeq.current) return null
      if (err instanceof Failure && err.status === 401) {
        setData(null)
        setReceivedAt(undefined)
        onAuthLost()
        return null
      }
      setData(null)
      setReceivedAt(undefined)
      if (isCatalogUnavailableError(err)) {
        setUnsupported(true)
        setReadError(err instanceof Failure ? err.message : '当前 Host 未提供全局模型目录接口，其他设置仍可查看')
      } else {
        setUnsupported(false)
        setReadError(errorMessage(err))
      }
      return null
    } finally {
      if (active.current && seq === loadSeq.current) setLoading(false)
    }
  }

  function resetDraft() {
    setModelId('')
    setTier('B')
    setAliasesRaw('')
    setEditing(null)
  }

  function startEdit(row: ModelTierRow) {
    if (writeDisabled) return
    setFeedback(null)
    setEditing(row)
    setModelId(row.model_id)
    setTier(row.tier)
    setAliasesRaw(row.aliases.join('\n'))
  }

  async function handleWriteFailure(err: unknown, actionLabel: string) {
    if (err instanceof Failure && err.status === 401) {
      onAuthLost()
      return
    }
    if (isCutoverPauseError(err)) {
      setCutoverPaused(true)
      setFeedback(null)
      return
    }
    if (err instanceof Failure && err.status === 409) {
      setFeedback({
        text: `${actionLabel}发生版本或别名冲突（409），已保留当前草稿并重新读取最新目录：${err.message}`,
        tone: 'error',
      })
      await load(false)
      return
    }
    setFeedback({
      text: `${actionLabel}失败：${errorMessage(err)}`,
      tone: 'error',
    })
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (writeDisabled || stale) return
    const validationError = validateModelTierDraft({
      modelId,
      tier,
      aliasesRaw,
      editing,
      existingIds,
    })
    if (validationError) {
      setFeedback({ text: validationError, tone: 'error' })
      return
    }
    const id = modelId.trim()
    const aliases = parseModelAliases(aliasesRaw)
    const version = editing ? editing.version : 'new'
    const label = editing ? `更新模型 ${id}` : `新增模型 ${id}`

    setWriting(true)
    setFeedback(null)
    try {
      const saved = await saveModelTier(id, version, { tier, aliases }, session.csrf)
      if (!active.current) return
      if (!isValidModelTierRow(saved)) {
        setFeedback({ text: `${label}回执格式异常，正在重新读取目录核对。`, tone: 'error' })
        await load(false)
        return
      }
      resetDraft()
      await load(true)
      onCatalogChanged?.()
      if (active.current) {
        setFeedback({
          text: `${label} 已保存（版本 ${saved.version}，档位 ${saved.tier}）。`,
          tone: 'ok',
        })
      }
    } catch (err) {
      if (!active.current) return
      await handleWriteFailure(err, label)
    } finally {
      if (active.current) setWriting(false)
    }
  }

  async function confirmDelete() {
    const target = pendingDelete
    if (!target || writeDisabled) return
    setWriting(true)
    setFeedback(null)
    try {
      await deleteModelTier(target.model_id, target.version, session.csrf)
      if (!active.current) return
      setPendingDelete(null)
      if (editing && editing.model_id === target.model_id) resetDraft()
      await load(true)
      onCatalogChanged?.()
      if (active.current) {
        setFeedback({ text: `已删除模型 ${target.model_id}。`, tone: 'ok' })
      }
    } catch (err) {
      if (!active.current) return
      setPendingDelete(null)
      await handleWriteFailure(err, `删除模型 ${target.model_id}`)
    } finally {
      if (active.current) setWriting(false)
    }
  }

  return (
    <section className="panel" aria-label="全局模型目录">
      <div className="panel-head">
        <h2>
          <ListChecks size={18} />
          全局模型目录
        </h2>
        <div className="row">
          {!canWrite && session.mode === 'live' && <span className="tag">只读模式</span>}
          {session.mode === 'live' && (
            <button
              type="button"
              className="btn sm"
              disabled={loading || writing}
              onClick={() => void load(true)}
            >
              <RefreshCw size={14} className={loading ? 'rotate' : ''} />
              {loading ? '读取中…' : receivedAt ? '刷新目录' : '读取目录'}
            </button>
          )}
        </div>
      </div>

      <p className="wb-guide">
        {session.mode === 'demo'
          ? '演示环境未连接 Host，无法读取或修改模型目录。'
          : '这里管理全局目录（按需读取，不轮询）。分级优先级：成员精确 > 全局精确 > 全局通配符 > 基础目录 > U；成员实际档位可能因个人规则而不同。'}
      </p>

      {writeNotice && session.mode === 'live' && (
        <div className="wb-sub-banner working" role="status" style={{ marginBottom: 12 }}>
          {writeNotice}
        </div>
      )}

      {cutoverPaused && (
        <div className="wb-sub-banner wb-cutover-banner" role="alert" style={{ marginBottom: 12 }}>
          <span>Host 正在蓝绿切流，模型目录暂时只读，已保留当前草稿，请待切流完成后刷新重试。</span>
          <button
            type="button"
            className="btn sm"
            disabled={loading || writing}
            onClick={() => void load(true)}
          >
            刷新重试
          </button>
        </div>
      )}

      {stale && (
        <div className="wb-sub-banner" role="alert" style={{ marginBottom: 12 }}>
          模型 <code>{editing?.model_id}</code> 已被更新或删除，草稿已保留。请核对最新目录后取消编辑或重新编辑。
        </div>
      )}

      {feedback && (
        <div
          className={`wb-sub-banner ${feedback.tone === 'ok' ? 'ok' : ''}`}
          role={feedback.tone === 'ok' ? 'status' : 'alert'}
          style={{ marginBottom: 12 }}
        >
          {feedback.text}
        </div>
      )}

      {readError && (
        <div className="wb-sub-banner" role="alert" style={{ marginBottom: 12 }}>
          {readError}
        </div>
      )}

      {canWrite && ready && (
        <form className="wb-catalog-form" aria-label="维护全局模型条目" onSubmit={(e) => void handleSubmit(e)}>
          <div className="wb-form-grid">
            <label className="wb-field">
              <span>规范 model_id</span>
              <input
                type="text"
                maxLength={96}
                placeholder="example-model"
                disabled={!!editing || writing}
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
              />
            </label>
            <label className="wb-field">
              <span>档位</span>
              <select
                aria-label="编辑模型档位"
                disabled={writing}
                value={tier}
                onChange={(e) => setTier(e.target.value)}
              >
                {MODEL_TIERS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label className="wb-field">
              <span>条目版本（CAS）</span>
              <input
                type="text"
                readOnly
                aria-label="条目版本"
                value={editing ? editing.version : 'new'}
              />
            </label>
            <label className="wb-field wide">
              <span>别名（逗号或换行分隔，可选）</span>
              <textarea
                rows={2}
                placeholder="alias-a, alias-b"
                disabled={writing}
                value={aliasesRaw}
                onChange={(e) => setAliasesRaw(e.target.value)}
              />
            </label>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <button type="submit" className="btn sm primary" disabled={writeDisabled || stale}>
              {writing ? '保存中…' : editing ? '保存修改' : '新增模型'}
            </button>
            {editing && (
              <button type="button" className="btn sm" disabled={writing} onClick={resetDraft}>
                取消编辑
              </button>
            )}
          </div>
        </form>
      )}

      {models && visible && (
        <>
          <div className="wb-toolbar">
            <label className="search">
              <Search size={16} />
              <input
                type="search"
                aria-label="搜索模型 ID 或别名"
                placeholder="搜索模型 ID 或别名"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select
              aria-label="模型档位"
              className="btn sm"
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value)}
            >
              <option value="">全部档位</option>
              {MODEL_TIERS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            {hasSource && (
              <label className="wb-check">
                <input
                  type="checkbox"
                  checked={overrideOnly}
                  onChange={(e) => setOverrideOnly(e.target.checked)}
                />
                <span>仅看人工覆盖 (override)</span>
              </label>
            )}
            <span className="subtle" role="status">
              显示 {visible.length} / {models.length} 条 · 读取于 {fmtTime(receivedAt)}
            </span>
          </div>

          {visible.length ? (
            <div className="table-scroll">
              <table className="data-table" aria-label="全局模型档位">
                <thead>
                  <tr>
                    <th>模型 ID</th>
                    <th>档位</th>
                    {hasSource && <th>来源</th>}
                    <th>别名</th>
                    <th>条目版本</th>
                    {canWrite && <th style={{ textAlign: 'right' }}>操作</th>}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const label = sourceLabel(row.source)
                    return (
                      <tr key={row.model_id}>
                        <td>
                          <code>{row.model_id}</code>
                        </td>
                        <td>
                          <span className="tag">{row.tier}</span>
                        </td>
                        {hasSource && (
                          <td>
                            {label ? (
                              <span className={`tag ${row.source === 'override' ? 'ok' : ''}`} title={row.source}>
                                {label}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                        )}
                        <td className="wb-wrap">{row.aliases.join('、') || '—'}</td>
                        <td>
                          <code>{row.version}</code>
                        </td>
                        {canWrite && (
                          <td>
                            <div className="wb-actions wb-catalog-actions">
                              <button
                                type="button"
                                className="btn sm"
                                disabled={writeDisabled}
                                onClick={() => startEdit(row)}
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className="btn sm danger"
                                disabled={writeDisabled}
                                onClick={() => {
                                  if (!writeDisabled) setPendingDelete(row)
                                }}
                              >
                                删除
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">{models.length ? '没有匹配的模型' : '全局模型目录为空'}</div>
          )}

          {audit !== null && (
            <details className="wb-guide" style={{ marginTop: 14, marginBottom: 0 }}>
              <summary>最近变更审计（{audit.length} 条）</summary>
              {audit.length ? (
                <div className="table-scroll" style={{ marginTop: 10 }}>
                  <table className="data-table" aria-label="模型目录变更审计">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>操作人</th>
                        <th>动作</th>
                        <th>模型 ID</th>
                        <th>档位</th>
                        <th>别名</th>
                      </tr>
                    </thead>
                    <tbody>
                      {audit.map((entry, idx) => (
                        <tr key={entry.id ?? `${entry.model_id}:${entry.changed_at}:${idx}`}>
                          <td>{formatAuditTimestamp(entry.changed_at)}</td>
                          <td><code>{entry.actor}</code></td>
                          <td>
                            <span className={`tag ${entry.action === 'delete' ? 'bad' : 'ok'}`}>
                              {entry.action === 'put' ? '写入' : entry.action === 'delete' ? '删除' : entry.action}
                            </span>
                          </td>
                          <td><code>{entry.model_id}</code></td>
                          <td>{entry.tier ? <span className="tag">{entry.tier}</span> : '—'}</td>
                          <td className="wb-wrap">{entry.aliases.join('、') || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>暂无变更记录。</p>
              )}
            </details>
          )}
        </>
      )}

      {pendingDelete && (
        <ConfirmDeleteDialog
          model={pendingDelete}
          busy={writing}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </section>
  )
}
