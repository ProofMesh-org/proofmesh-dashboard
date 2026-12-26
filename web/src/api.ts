export class Failure extends Error {
  status = 0
}

export async function api<T>(path: string, body?: object, csrf?: string): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || result == null) {
    const err = new Failure(typeof result?.detail === 'string' ? result.detail : `请求失败 (HTTP ${response.status})`)
    err.status = response.status
    throw err
  }
  return result
}

export function errorMessage(e: unknown) {
  return e instanceof Failure ? e.message : '连接中断，请检查控制台服务'
}

export function fmtTime(ts: number | null | undefined) {
  if (!ts || !Number.isFinite(ts)) return '—'
  const d = new Date(ts * 1000)
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

export function fmtDuration(sec: number | null | undefined) {
  if (sec == null || !Number.isFinite(sec)) return '—'
  const s = Math.max(0, Math.floor(sec))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return `${d}天 ${h}小时`
  if (h > 0) return `${h}小时 ${m}分`
  return `${m}分 ${s % 60}秒`
}
