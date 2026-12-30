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
// UI action identifiers only. Session.writable reports the maintenance switch.
export type BusinessAction =
  | 'task.policy'
  | 'token.trust' | 'token.untrust' | 'token.revoke'
  | 'github.roles' | 'github.remove'
  | 'notice.publish' | 'notice.schedule' | 'notice.revoke'
  | 'setting.update' | 'tiers.reload'
  | 'node.contributor'
export type Session = {
  authenticated: boolean
  mode: 'demo' | 'live'
  writable: boolean
  csrf: string
}
export type Audit = { action: string; actor: string; result: string; at: number }
export type Tool = { key: string; title: string; rows: { label: string; value: string }[] }
export type Overview = {
  snapshot: Snapshot
  history: Sample[]
  audit: Audit[]
  tools: Tool[]
  interval: number
}

export type WorkerRow = {
  worker_id: string
  display_name: string | null
  member_id: string | null
  status: string
  health_status: string | null
  backend: string
  worker_version: string | null
  active_jobs: number
  max_concurrency: number
  busy_slots: number
  available_slots: number | null
  jobs_completed: number
  jobs_failed: number
  trusted: boolean
  trusted_dispatch: boolean | null
  shared_drafts: boolean
  verification_checks: number | null
  environment_faults: number | null
  canary_passed: number | null
  canary_failed: number | null
  quarantined: boolean
  quarantine_reason: string | null
  cooldown_until: number | null
  cooldown_reason: string | null
  probe_pending: boolean
  last_heartbeat_at: number | null
  environment_id: string | null
  capability: string | null
}

export type OpsSummary = {
  outcomes: {
    tasks_total: number | null
    tasks_active: number | null
    tasks_merged: number | null
    tasks_failed: number | null
    paused_count: number | null
    open_nodes: number | null
    leased_nodes: number | null
    verified_leaves: number | null
    verified_lines: number | null
    accepted_decompositions: number | null
    assisted_handoffs: number | null
    needs_replan_nodes: number | null
    pending_replan_proposals: number | null
  }
  roles: {
    planner: number | null
    prover: number | null
    prover_working: number | null
    prover_connected: number | null
    prover_leased: number | null
    researcher: number | null
    verifier: number | null
  }
  runtime: {
    uptime_seconds: number | null
    verify_pass_rate_pct: number | null
    total_active_minutes: number | null
  }
  alerts: { code: string; severity: string; message: string | null }[]
  workers: WorkerRow[]
  pool_perf: {
    attempt_p50_ms: number | null
    attempt_p95_ms: number | null
    attempt_samples: number | null
    rss_p50_mb: number | null
    rss_p95_mb: number | null
    rss_max_mb: number | null
    rss_samples: number | null
    quorum_conflicts: number | null
    attempt_classes: Record<string, number>
    by_worker: { worker_id: string; counts: Record<string, number> }[]
  }
  activity: {
    verifications: {
      run_id: number | null
      task_id: string | null
      node_id: string | null
      tier: string | null
      ok: boolean | null
      duration_ms: number | null
      lean_error_digest: string | null
      verifiable_fact: string | null
    }[]
    completions: {
      task_id: string | null
      node_id: string | null
      model_id: string | null
      harness: string | null
      outcome: string | null
      ended_at: number | null
    }[]
    leases: { queue: string | null; holder: string | null; expires_at: number | null }[]
  }
  schedule: {
    mode: string | null
    generation: number | null
    task_id: string | null
    starts_at: number | null
    expires_at: number | null
    deadline: number | null
    body: string | null
  } | null
  deployment: { label: string; value: string; source: string }[]
  tier_reload: {
    version: number | null
    digest: string | null
    global_rule_count: number | null
    member_rule_count: number | null
    supported: boolean | null
    status: string | null
  } | null
}

export type TaskFilter = 'all' | 'proposals' | 'replan' | 'dispatch' | 'paused' | 'ready'

export type TaskCounts = Record<TaskFilter, number>

export type TaskItem = {
  task_id: string
  module_name?: string | null
  status: string
  backend?: string | null
  priority: number
  dispatch_enabled: boolean
  catalogue_paused?: boolean
  pause_reason?: string | null
  owner_planner?: string | null
  co_planners?: string[]
  tags?: string[]
  open_nodes: number
  leased_nodes: number
  paused_count?: number
  verified_leaves: number
  total_leaves: number
  needs_replan_nodes: number
  pending_replan_proposals: number
  recent_activity_at?: number | null
  solvability?: { ready?: boolean; blockers?: string[]; tags?: string[] } | null
}

export type TasksData = {
  tasks: TaskItem[]
  total?: number
  filtered?: number
  page?: number
  page_size?: number
  total_pages?: number
  counts?: TaskCounts
  target?: TaskItem | null
  remote_page?: boolean
}

export type TaskProposal = {
  proposal_id: string
  target_node_id?: string
  node_id?: string
  status?: string
  proposer?: string
  author?: string
  proposer_member?: string
  proposer_model_id?: string
  proposer_tier?: string
  proposer_harness?: string
  rationale?: string
  reason?: string
  summary?: string
  created_at?: number
  child_specs?: unknown[]
  keep_children?: unknown[]
  children?: unknown[]
  [key: string]: unknown
}

export type TokenRow = {
  token_id: string | null
  member_id: string
  participant_worker_id?: string | null
  token_hint?: string | null
  label?: string | null
  role?: string | null
  roles: string[]
  active: boolean
  source?: string | null
  created_at?: number | null
  last_used_at?: number | null
  revoked_at?: number | null
  expires_at?: number | null
}

export type GithubMember = {
  login: string
  github_id: number
  member_id: string
  roles: string | string[]
}

export type GithubData = {
  members: GithubMember[]
  total: number
  admin_count?: number | null
  requests: GithubMember[]
  legacy: { source: string; member_id?: string | null; token_hint: string; last_used_at?: number | null; revoked_at?: number | null }[]
  audit: { at: number; actor: string; action: string; github_id: number; member_id: string }[]
  remote_search?: boolean
}

export type SettingEntry = {
  value: unknown
  startup: unknown
  overridden: boolean
  version?: number
}

export type NoticeItem = {
  id: number
  request_key?: string
  task_id?: string | null
  deadline?: number | null
  publisher?: string
  body: string
  audience?: string
  level?: string
  public?: boolean
  action?: string
  delivered?: number | null
  acknowledged?: number | null
  starts_at?: number | null
  expires_at?: number | null
  revoked_at?: number | null
  created_at?: number | null
}

export type OpsConfigData = {
  broadcast_notices: NoticeItem[]
  site_notices: NoticeItem[]
  schedule: OpsSummary['schedule']
  settings: Record<string, SettingEntry>
  controls: { key: string; label?: string; help?: string; value: unknown; startup: unknown; overridden: boolean; version?: number; boolean?: boolean }[]
  deployment: { label: string; value: string; source: string }[]
  tier_reload: OpsSummary['tier_reload']
  persistent: boolean
}

export type AdminNodeDetail = {
  node_id: string
  task_id: string
  status: string
  difficulty: string
  contributor: string | null
  canonical_member: string | null
  history: {
    id: number
    at: number
    actor: string
    old_contributor: string | null
    new_contributor: string
    reason: string
  }[]
}

export type HostProbeWindow = '15m' | '1h' | '6h' | '24h' | '168h'

export type HostProbeData = {
  at: number
  window: HostProbeWindow
  window_seconds: number
  observed_seconds: number
  samples: number
  available: boolean
  host: {
    hostname: string | null
    os: string | null
    uptime_seconds: number | null
    interface: string | null
  }
  probes: {
    cpu: {
      used_pct: number | null
      cores: number
      load1: number | null
      load5: number | null
      load15: number | null
    } | null
    memory: {
      total_bytes: number
      used_bytes: number
      available_bytes: number
      used_pct: number
      swap_total_bytes: number
      swap_used_bytes: number
    } | null
    disk: {
      mount: string
      total_bytes: number
      used_bytes: number
      free_bytes: number
      used_pct: number
    } | null
  }
  traffic_billing: {
    window_tx_bytes: number
    window_rx_bytes: number
    window_tx_mib: number
    window_rx_mib: number
    window_tx_gib: number
    window_rx_gib: number
    total_tx_bytes: number | null
    total_rx_bytes: number | null
    tx_gib_per_hour: number
    projected_gib_per_day: number
    projected_gib_per_month: number
    unit_price_cny_per_gib: number
    window_cost_cny: number
    projected_month_cost_cny: number
  }
  bandwidth_billing: {
    current_tx_mbps: number
    current_rx_mbps: number
    avg_tx_mbps: number
    avg_rx_mbps: number
    p95_tx_mbps: number
    peak_tx_mbps: number
    peak_rx_mbps: number
    recommended_mbps: number
    p95_recommended_mbps: number
    tier1_cny_per_mbps: number
    tier2_cny_per_mbps: number
    peak_month_cost_cny: number
    p95_month_cost_cny: number
  }
  recommendation: {
    mode: 'traffic' | 'bandwidth'
    monthly_savings_cny: number
  }
  series: {
    at: number
    cpu_pct: number | null
    mem_pct: number | null
    disk_pct: number | null
    tx_mbps: number | null
    rx_mbps: number | null
  }[]
}
