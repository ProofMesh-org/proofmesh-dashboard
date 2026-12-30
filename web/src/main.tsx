import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  ArrowRight,
  Boxes,
  ChartNoAxesCombined,
  Check,
  ChevronRight,
  CircleAlert,
  Coins,
  FileClock,
  KeyRound,
  LayoutGrid,
  ListChecks,
  LogOut,
  Megaphone,
  Menu,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react'
import './style.css'
import { api, errorMessage, Failure, fmtTime } from './api'
import { freshness, measurement, menuTarget, sourceHealth } from './monitor'
import { useMonitor } from './useMonitor'
import { Home, Usage } from './Overview'
import { AuditLog, Fleet, serviceNames, serviceStates, Tools } from './Operations'
import { AccessPage, AttributionPage, ConfigPage, TasksPage } from './Workbench'
import { PointsPage } from './Points'
import type { Session } from './types'

const pages = [
  ['home', '运行概览', LayoutGrid, '监控中心'],
  ['usage', '消费分析', ChartNoAxesCombined, null],
  ['fleet', '验证池', Boxes, null],
  ['points', '积分池与激励实验', Coins, null],
  ['tasks', '任务与提案', ListChecks, '运维操作'],
  ['config', '公告与设置', Megaphone, null],
  ['access', '成员与令牌', KeyRound, null],
  ['attribution', '节点归属', UserCheck, null],
  ['tools', '运维工具', Wrench, '系统管理'],
  ['audit', '操作记录', FileClock, null],
] as const

function current() {
  return pages.find(([id]) => id === location.hash.slice(1)) ?? pages[0]
}

function Brand() {
  return (
    <div className="brand">
      <svg width="34" height="36" viewBox="0 0 34 36" fill="none" aria-hidden>
        <path d="M17 2 31 10 17 18 3 10Z" fill="#b6bcff" />
        <path d="m3 13 12.5 7.2V34L3 26.8z" fill="#767af7" />
        <path d="M31 13 18.5 20.2V34L31 26.8z" fill="#949aff" />
        <path d="m17 7 5.5 3-5.5 3-5.5-3z" fill="#171a31" />
      </svg>
      ProofMesh
    </div>
  )
}

function Login({ done }: { done: (s: Session) => void }) {
  const [err, setErr] = useState(''),
    [busy, setBusy] = useState(false)
  return (
    <div className="entrance">
      <form
        className="panel login"
        onSubmit={async (e) => {
          e.preventDefault()
          setErr('')
          setBusy(true)
          try {
            done(await api<Session>('login', { password: new FormData(e.currentTarget).get('password') }))
          } catch (e) {
            setErr(errorMessage(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <Brand />
        <h1>登录运维控制台</h1>
        <label>
          控制台密码
          <input name="password" autoComplete="current-password" type="password" required maxLength={256} />
        </label>
        {err && <div role="alert">{err}</div>}
        <button className="btn primary" disabled={busy}>
          {busy ? '正在验证…' : '登录'} <ArrowRight size={16} />
        </button>
      </form>
    </div>
  )
}

function Confirm({
  enabled,
  demo,
  busy,
  close,
  submit,
}: {
  enabled: boolean
  demo: boolean
  busy: boolean
  close: () => void
  submit: (phrase: string) => void
}) {
  const [phrase, setPhrase] = useState('')
  const ref = useRef<HTMLDialogElement>(null)
  const expected = enabled ? 'ENABLE' : 'DISABLE'
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="change-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (phrase === expected && !busy) submit(phrase)
        }}
      >
        <h2 id="change-title">
          <CircleAlert size={20} />
          {enabled ? '开启' : '关闭'}维护模式
        </h2>
        <p>
          {demo
            ? '本次演练仅改变模拟状态。'
            : enabled
              ? '开启后，Host 将拒绝大部分 API 和 MCP 请求。请确认已通知使用者。'
              : '关闭后，Host 将恢复接受请求。请确认维护工作已完成。'}
        </p>
        <label>
          输入 <strong>{expected}</strong> 确认
          <input autoFocus autoComplete="off" value={phrase} onChange={(e) => setPhrase(e.target.value)} />
        </label>
        <div className="row">
          <button className="btn" type="button" onClick={close} disabled={busy}>
            取消
          </button>
          <button className="btn primary" disabled={busy || phrase !== expected}>
            {busy ? '等待回执…' : '确认操作'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function Console({ session, exit }: { session: Session; exit: () => void }) {
  const [page, setPage] = useState(current),
    [hours, setHours] = useState(24),
    [menu, open] = useState(false)
  const { result, summary, overviewError, summaryError, busy, now, load } = useMonitor(hours, exit)
  const [error, setError] = useState(''),
    [success, setSuccess] = useState('')
  const [change, showChange] = useState<boolean | null>(null),
    [sending, setSending] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const navigation = useRef<HTMLElement>(null)
  const [id, label] = page
  const demo = session.mode === 'demo'
  const data = result?.data
  const ops = summary?.data
  const snap = data?.snapshot
  const chart = id === 'home' || id === 'usage'
  const detail = ['points', 'tasks', 'access', 'config', 'attribution'].includes(id)
  const rangeChanged = chart && result && result.hours !== hours
  const health = snap && sourceHealth(snap.services)
  const stale = snap && freshness(snap.at, now)
  const pendingProposals = measurement(ops?.outcomes.pending_replan_proposals)
  const alertCount = ops?.alerts.length || snap?.alerts.length

  function closeMenu() {
    open(false)
    requestAnimationFrame(() => opener.current?.focus())
  }

  useEffect(() => {
    function navigate() {
      setPage(current())
      open(false)
      showChange(null)
      window.scrollTo(0, 0)
      requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])

  useEffect(() => {
    document.title = label + ' · ProofMesh'
  }, [label])

  useEffect(() => {
    if (!menu) return
    const narrow = window.matchMedia('(max-width: 1120px)')
    const resize = () => {
      if (!narrow.matches) open(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu()
    }
    navigation.current?.querySelector<HTMLAnchorElement>('[aria-current]')?.focus()
    narrow.addEventListener('change', resize)
    window.addEventListener('keydown', escape)
    return () => {
      narrow.removeEventListener('change', resize)
      window.removeEventListener('keydown', escape)
    }
  }, [menu])

  function failed(e: unknown) {
    if (e instanceof Failure && e.status === 401) {
      exit()
      return
    }
    if (menu) closeMenu()
    setError(errorMessage(e))
  }

  async function send(confirmation: string) {
    if (sending || change === null) return
    if (snap?.maintenance !== !change || overviewError || freshness(snap.at, Date.now())) {
      showChange(null)
      setSuccess('')
      setError('维护状态已变化或快照已过期。请刷新后重新确认。')
      return
    }
    setSending(true)
    setSuccess('')
    setError('')
    try {
      const response = await api<{ enabled: boolean }>(
        'maintenance',
        { enabled: change, expected: !change, confirmation },
        session.csrf,
      )
      if (response.enabled !== change) throw new Failure('维护回执与目标状态不一致')
      setSuccess(fmtTime(Date.now() / 1000) + ' · ' + (demo ? '模拟' : '') + '维护操作回执 · 已' +
        (response.enabled ? '开启' : '关闭'))
      await load(true)
    } catch (e) {
      if (e instanceof Failure && e.status === 401) return exit()
      setError(
        e instanceof Failure && e.status >= 400 && e.status < 500
          ? e.message
          : errorMessage(e) + '。维护结果待核对，请查阅当前状态与操作记录，勿重复提交。',
      )
      await load(true)
    } finally {
      showChange(null)
      setSending(false)
    }
  }

  return (
    <div className={'layout' + (menu ? ' mobile-open' : '')}>
      <button className="skip-content" hidden={menu} onClick={() => heading.current?.focus()}>跳至主要内容</button>
      {menu && <button className="scrim" tabIndex={-1} aria-label="收起菜单" onClick={closeMenu} />}
      <aside className="sidebar" id="navigation">
        <Brand />
        {menu && <button className="close-menu" aria-label="关闭菜单" onClick={closeMenu}><X size={18} /></button>}
        <nav
          ref={navigation}
          aria-label="主菜单"
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
            const links = Array.from(event.currentTarget.querySelectorAll('a'))
            const target = menuTarget(event.key, links.indexOf(event.target as HTMLAnchorElement), links.length)
            if (target == null) return
            event.preventDefault()
            links[target].focus()
          }}
        >
          {pages.map(([p, name, Icon, section]) => (
            <div key={p}>
              {section && <small>{section}</small>}
              <a
                href={'#' + p}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                  open(false)
                  if (p === id) requestAnimationFrame(() => heading.current?.focus())
                }}
                aria-current={p === id ? 'page' : undefined}
              >
                <Icon size={18} />
                <span>{name}</span>
                {p === 'tasks' && !!pendingProposals && <em aria-label={pendingProposals + ' 条待审提案'}>{pendingProposals}</em>}
                {p === 'tools' && !!alertCount && <em aria-label={alertCount + ' 条告警'}>{alertCount}</em>}
              </a>
            </div>
          ))}
        </nav>
        <div className="side-tail">
          <div className="cluster">
            <Activity size={18} />
            <div>
              ProofMesh Host<small>{snap?.version ?? '版本未上报'}</small>
            </div>
          </div>
          <div className="identity">
            <ShieldCheck size={19} />
            {demo ? '仅可演练维护' : session.writable && session.csrf ? '操作员 · Host 复核权限' : '只读会话'}
            {!demo && (
              <button
                aria-label="退出登录"
                title="退出登录"
                onClick={async () => {
                  try {
                    await api('logout', {}, session.csrf)
                    exit()
                  } catch (e) {
                    failed(e)
                  }
                }}
              >
                <LogOut size={17} />
              </button>
            )}
          </div>
        </div>
      </aside>
      <div className="content" inert={menu}>
        <header className="topbar">
          <button
            ref={opener}
            className="menu btn"
            aria-label="打开菜单"
            aria-expanded={menu}
            aria-controls="navigation"
            onClick={() => open(true)}
          >
            <Menu size={18} />
          </button>
          <div className="crumb">
            运维控制台 <ChevronRight size={15} />
            <strong>{label}</strong>
          </div>
          <span className={'environment' + (demo ? ' demo' : '')}>
            <i className="led" />
            {demo ? '演示环境' : '在线环境'}
          </span>
          <span className="updated numeric" aria-busy={busy}>
            <span>快照采样 {snap ? fmtTime(snap.at) : overviewError ? '失败' : '读取中'}</span>
            <span>摘要读取 {summary ? fmtTime(summary.readAt) : summaryError ? '失败' : overviewError ? '—' : '读取中'}</span>
          </span>
          <button
            className="btn refresh"
            aria-label="刷新数据"
            title="刷新概览快照与运维摘要，每 30 秒自动读取。详情需在页内刷新。"
            disabled={busy}
            onClick={() => void load(true)}
          >
            <RefreshCw size={16} className={busy ? 'rotate' : ''} />
          </button>
        </header>
        <main>
          <div className="heading">
            <h1 ref={heading} tabIndex={-1}>{label}</h1>
            {chart && (
              <div className="ranges" role="group" aria-label="趋势范围">
                {[1, 6, 24, 168].map((v) => (
                  <button key={v} aria-pressed={hours === v} onClick={() => setHours(v)}>
                    {v === 168 ? '7 天' : v + ' 小时'}
                  </button>
                ))}
              </div>
            )}
          </div>
          {health && snap && (
            <div className="monitor-strip" aria-label="值班摘要" role="group">
              <a href="#tools">
                <i className={health.healthy ? 'led' : 'led warn'} />
                数据源可用 <strong>{health.label}</strong>
              </a>
              <a href="#fleet">验证排队 <strong>{measurement(snap.metrics.queued) ?? '—'}</strong></a>
              <a href="#tasks">待审提案 <strong>{pendingProposals ?? '—'}</strong></a>
              <a href="#tools">
                {snap.maintenance == null ? '维护状态未知' : snap.maintenance ? '维护中' : '维护已关闭'}
              </a>
              {detail && <span>顶部只刷新快照和摘要，详情请在本页重新读取。</span>}
            </div>
          )}
          {(overviewError || summaryError || stale) && (
            <div role="alert" className="banner">
              <CircleAlert size={17} />
              <div>
                {overviewError && (
                  <p>概览读取失败，{overviewError}。{data && '正在显示上次成功读取的快照。'}</p>
                )}
                {summaryError && (
                  <p>运维摘要读取失败，{summaryError}。暂时无法确认待审提案和节点明细。</p>
                )}
                {stale && <p>{stale}。</p>}
              </div>
              <button disabled={busy} onClick={() => void load(true)}>重试读取</button>
            </div>
          )}
          {rangeChanged && (
            <div role="status" className="banner">
              {busy ? '正在切换时段' : '未能切换时段'}，当前趋势仍为
              {result.hours === 168 ? '7 天' : result.hours + ' 小时'}。
              {!busy && <button onClick={() => setHours(result.hours)}>返回此时段</button>}
            </div>
          )}
          {error && (
            <div role="alert" className="banner">
              <CircleAlert size={17} />
              {error}
              <button aria-label="关闭操作提示" onClick={() => setError('')}><X size={16} /></button>
            </div>
          )}
          {success && (
            <div role="status" className="banner success">
              <Check size={17} />
              {success}
              <button aria-label="关闭通知" onClick={() => setSuccess('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {snap && health && (snap.maintenance || health.failed.length > 0) && (
            <div className="banner" role="status">
              <CircleAlert size={17} />
              <div>
                {snap.maintenance && <p>维护模式已开启，部分服务暂停。</p>}
                {health.failed.length > 0 && (
                  <p>
                    {health.failed.length} 个数据源未能读取，
                    {health.failed.map(({ key, status }) =>
                      (serviceNames.get(key) ?? key) + '（' + (serviceStates.get(status) ?? status) + '）',
                    ).join('、')}。缺测项显示为 —。
                  </p>
                )}
              </div>
              {id !== 'tools' && <a href="#tools">查看运维</a>}
            </div>
          )}
          {id !== 'points' && !result && !overviewError && (
            <div role="status" className="empty panel">
              正在读取指标…
            </div>
          )}
          {id === 'points' && <PointsPage session={session} onAuthLost={exit} />}
          {result && (
            <>
              {id === 'home' && <Home {...result} ops={ops} />}
              {id === 'usage' && <Usage {...result} allowExport={!rangeChanged} />}
              {id === 'fleet' && <Fleet data={result.data} ops={ops} demo={demo} />}
              {id === 'tasks' && (
                <TasksPage session={session} onAuthLost={exit} onRefreshAll={() => void load(true)} />
              )}
              {id === 'config' && (
                <ConfigPage session={session} onAuthLost={exit} onRefreshAll={() => void load(true)} />
              )}
              {id === 'access' && (
                <AccessPage session={session} onAuthLost={exit} onRefreshAll={() => void load(true)} />
              )}
              {id === 'attribution' && (
                <AttributionPage session={session} onAuthLost={exit} onRefreshAll={() => void load(true)} />
              )}
              {id === 'tools' && (
                <Tools
                  data={result.data}
                  ops={ops}
                  session={session}
                  onChange={showChange}
                  maintenanceBlocked={
                    sending ? '正在核对维护操作回执。' : overviewError ? '快照读取失败，请刷新后核对维护状态。' : stale
                  }
                />
              )}
              {id === 'audit' && <AuditLog data={result.data} />}
            </>
          )}
          <footer>
            {demo ? '演示数据 · 未连接线上服务' : '数据来自已配置的 ProofMesh Host'}
            <span>快照和摘要每 30 秒刷新 · 时间按本机时区显示</span>
          </footer>
        </main>
      </div>
      {change !== null && (
        <Confirm enabled={change} busy={sending} demo={demo} close={() => showChange(null)} submit={send} />
      )}
    </div>
  )
}

function App() {
  const [session, set] = useState<Session>(),
    [error, fail] = useState('')
  useEffect(() => {
    api<Session>('session')
      .then(set)
      .catch((e) => fail(errorMessage(e)))
  }, [])
  if (!session)
    return (
      <div className="entrance">
        <div role="status">
          {error || '正在连接控制台…'}
          {error && (
            <button className="btn" onClick={() => location.reload()}>
              重新连接
            </button>
          )}
        </div>
      </div>
    )
  if (!session.authenticated) return <Login done={set} />
  return <Console session={session} exit={() => set({ ...session, authenticated: false, csrf: '' })} />
}

createRoot(document.getElementById('root')!).render(<App />)
