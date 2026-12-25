export type Metrics = Record<
  | 'tokens'
  | 'input'
  | 'output'
  | 'exploration'
  | 'compile_seconds'
  | 'attempts'
  | 'passed'
  | 'online'
  | 'busy'
  | 'slots'
  | 'queued'
  | 'p95_ms'
  | 'workers'
  | 'active_tasks'
  | 'verified',
  number | null
>
export type Sample = Metrics & { at: number }
export type Snapshot = {
  at: number
  metrics: Metrics
  models: { name: string; tokens: number | null; sessions: number | null; verified: number | null }[]
  alerts: { code: string; severity: string }[]
  version: string | null
  maintenance: boolean | null
  capacity: { tier: string; workers: number | null; free: number | null; queued: number | null }[]
  builds: { module: string; status: string; attempts: number | null; waiting: number | null }[]
  jobs: { state: string; count: number | null }[]
  services: { key: string; status: string }[]
}
export type Session = { authenticated: boolean; mode: 'demo' | 'live'; writable: boolean; csrf: string }
export type Audit = { action: string; actor: string; result: string; at: number }
export type Tool = { key: string; title: string; rows: { label: string; value: string }[] }
export type Overview = {
  snapshot: Snapshot
  history: Sample[]
  audit: Audit[]
  tools: Tool[]
  interval: number
}
