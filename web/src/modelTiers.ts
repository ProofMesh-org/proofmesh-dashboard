import { apiRequest, Failure, fmtTime } from './api.ts'
import type { Session } from './types'

export const MODEL_TIERS = ['S', 'A', 'B', 'C', 'U'] as const
export type ModelTierLevel = (typeof MODEL_TIERS)[number]

export const CUTOVER_PAUSE_ERROR = 'model catalog writes paused during host cutover'

const CANONICAL_MODEL_RE = /^[a-z0-9][a-z0-9.+:/-]{0,95}$/

export type ModelTierRow = {
  model_id: string
  tier: string
  aliases: string[]
  /** Always preserved as an opaque string (may exceed JS Number.MAX_SAFE_INTEGER). */
  version: string
  source?: string
}

export type ModelTierAuditEntry = {
  id?: number | string
  actor: string
  changed_at: string | number
  action: string
  model_id: string
  tier?: string | null
  aliases: string[]
}

export type ModelTierCatalogResponse = {
  models: ModelTierRow[]
  audit?: ModelTierAuditEntry[]
}

export const MODEL_SOURCE_LABELS: Record<string, string> = {
  catalog: '评测基准',
  routing_default: '路由默认',
  override: '人工覆盖',
  routing_override: '路由覆盖',
  pattern: '历史兼容',
  reserved: '保留项',
  unknown: '待定',
}

export function sourceLabel(source?: string): string | null {
  const key = source?.trim()
  if (!key) return null
  return MODEL_SOURCE_LABELS[key] ?? key
}

export function canWriteModelCatalog(session: Session): boolean {
  return (
    session.mode === 'live' &&
    session.authenticated === true &&
    session.writable === true &&
    typeof session.csrf === 'string' &&
    session.csrf.trim().length > 0
  )
}

export function modelCatalogWriteNotice(session: Session): string | null {
  if (session.mode === 'demo') return '演示环境未连接 Host，模型目录仅作说明展示，不可读取或写入。'
  if (!canWriteModelCatalog(session)) {
    return '当前会话为只读模式（未开启写权限），仅可查看全局模型目录。'
  }
  return null
}

/** Single-segment URL encoding for model_id (supports `/`, `:`, `+`, and literal `reload`) and exact string version. */
export function modelTierPath(modelId: string, version: string): string {
  return `ops/model-tiers/${encodeURIComponent(modelId)}?version=${encodeURIComponent(version)}`
}

export function parseModelAliases(raw: string): string[] {
  return raw
    .split(/[\n,，]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function validateModelTierDraft(params: {
  modelId: string
  tier: string
  aliasesRaw: string
  editing: ModelTierRow | null
  existingIds: ReadonlySet<string>
}): string {
  const id = params.modelId.trim()
  if (!id) return '请输入规范 model_id'
  if (!CANONICAL_MODEL_RE.test(id)) {
    return '规范 model_id 仅允许小写字母、数字及 . + : / -，且长度不超过 96'
  }
  if (!params.editing && params.existingIds.has(id)) {
    return '该 model_id 已存在，请在列表中选择编辑'
  }
  if (!MODEL_TIERS.includes(params.tier as ModelTierLevel)) {
    return '档位必须为 S、A、B、C 或 U'
  }
  const aliases = parseModelAliases(params.aliasesRaw)
  const seen = new Set<string>([id])
  for (const alias of aliases) {
    if (!CANONICAL_MODEL_RE.test(alias)) {
      return `别名「${alias}」格式无效：仅允许小写字母、数字及 . + : / -`
    }
    if (seen.has(alias)) {
      return `存在重复名称：${alias}`
    }
    seen.add(alias)
  }
  return ''
}

export function isValidModelTierRow(row: unknown): row is ModelTierRow {
  if (!row || typeof row !== 'object') return false
  const r = row as Record<string, unknown>
  if (
    typeof r.model_id !== 'string' ||
    !r.model_id ||
    typeof r.tier !== 'string' ||
    typeof r.version !== 'string' ||
    !r.version ||
    !Array.isArray(r.aliases) ||
    !r.aliases.every((alias) => typeof alias === 'string')
  ) {
    return false
  }
  if (r.source !== undefined && typeof r.source !== 'string') return false
  return true
}

export function isValidModelCatalogResponse(payload: unknown): payload is ModelTierCatalogResponse {
  if (!payload || typeof payload !== 'object') return false
  const data = payload as Record<string, unknown>
  if (!Array.isArray(data.models) || !data.models.every(isValidModelTierRow)) return false
  if (data.audit !== undefined) {
    if (!Array.isArray(data.audit)) return false
    const validAudit = data.audit.every((entry) => {
      if (!entry || typeof entry !== 'object') return false
      const item = entry as Record<string, unknown>
      return (
        typeof item.actor === 'string' &&
        (typeof item.changed_at === 'string' || typeof item.changed_at === 'number') &&
        typeof item.action === 'string' &&
        typeof item.model_id === 'string' &&
        (item.tier === undefined || item.tier === null || typeof item.tier === 'string') &&
        Array.isArray(item.aliases) &&
        item.aliases.every((alias) => typeof alias === 'string')
      )
    })
    if (!validAudit) return false
  }
  return true
}

/** Strictly matches Host blue/green cutover write-pause 503; generic 503 must not be mislabeled as cutover. */
export function isCutoverPauseError(err: unknown): boolean {
  if (!(err instanceof Failure) || err.status !== 503) return false
  return err.code === CUTOVER_PAUSE_ERROR || err.message.trim() === CUTOVER_PAUSE_ERROR
}

export function isCatalogUnavailableError(err: unknown): boolean {
  return err instanceof Failure && (err.status === 404 || err.status === 405)
}

export function filterModelTiers(
  models: ModelTierRow[],
  query: string,
  tier: string,
  overrideOnly: boolean,
  hasSource: boolean,
): ModelTierRow[] {
  const needle = query.trim().toLowerCase()
  return models.filter((row) => {
    if (tier && row.tier !== tier) return false
    if (overrideOnly && hasSource && row.source !== 'override') return false
    if (!needle) return true
    const label = sourceLabel(row.source) ?? ''
    return [row.model_id, ...row.aliases, row.source ?? '', label].some((part) =>
      part.toLowerCase().includes(needle),
    )
  })
}

export function formatAuditTimestamp(value: string | number): string {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return fmtTime(value > 1e12 ? Math.floor(value / 1000) : value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return '—'
    const ms = Date.parse(trimmed)
    if (Number.isFinite(ms)) return fmtTime(Math.floor(ms / 1000))
    return trimmed
  }
  return '—'
}

export function fetchModelCatalog(): Promise<ModelTierCatalogResponse> {
  return apiRequest<ModelTierCatalogResponse>('ops/model-tiers', { method: 'GET' })
}

export function saveModelTier(
  modelId: string,
  version: string,
  body: { tier: string; aliases: string[] },
  csrf: string,
): Promise<ModelTierRow> {
  return apiRequest<ModelTierRow>(modelTierPath(modelId, version), {
    method: 'PUT',
    body,
    csrf,
  })
}

export function deleteModelTier(modelId: string, version: string, csrf: string): Promise<void> {
  return apiRequest<void>(modelTierPath(modelId, version), {
    method: 'DELETE',
    csrf,
  })
}
