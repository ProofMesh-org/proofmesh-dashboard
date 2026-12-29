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
import { api, errorMessage, Failure } from './api'
import { Home, Usage } from './Overview'
import { AuditLog, Fleet, Tools } from './Operations'
import { AccessPage, AttributionPage, ConfigPage, TasksPage } from './Workbench'
import { PointsPage } from './Points'
import type { OpsSummary, Overview, Session } from './types'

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
  const [result, setResult] = useState<{ data: Overview; ops?: OpsSummary; hours: number }>()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [success, setSuccess] = useState('')
  const [change, showChange] = useState<boolean | null>(null),
    [sending, setSending] = useState(false)
  const seq = useRef(0)
  const [id, label] = page
  const demo = session.mode === 'demo'
  const data = result?.data
  const ops = result?.ops
  const snap = data?.snapshot
  const chart = id === 'home' || id === 'usage'

  useEffect(() => {
    function navigate() {
      setPage(current())
      open(false)
      window.scrollTo(0, 0)
      setSuccess('')
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') open(false)
    }
    window.addEventListener('hashchange', navigate)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('hashchange', navigate)
      window.removeEventListener('keydown', escape)
    }
  }, [])

  useEffect(() => {
    document.title = label + ' · ProofMesh'
  }, [label])

  function failed(e: unknown) {
    if (e instanceof Failure && e.status === 401) {
      exit()
      return
    }
    setError(errorMessage(e))
  }

  async function load(force = false) {
    const number = ++seq.current
    setBusy(true)
    try {
      const [ov, summary] = await Promise.all([
        api<Overview>('overview?hours=' + hours + (force ? '&refresh=true' : '')),
        api<OpsSummary>('ops/summary').catch(() => undefined),
      ])
      if (number === seq.current) {
        setResult({ data: ov, ops: summary, hours })
        setError('')
      }
    } catch (e) {
      if (number === seq.current) failed(e)
    } finally {
      if (number === seq.current) setBusy(false)
    }
  }

  useEffect(() => {
    void load()
    const tick = () => {
      if (!document.hidden) void load()
    }
    const timer = setInterval(tick, 30000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      seq.current++
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [hours])

  async function send(confirmation: string) {
    setSending(true)
    setSuccess('')
    setError('')
    try {
      const response = await api<{ enabled: boolean }>(
        'maintenance',
        { enabled: change, expected: !change, confirmation },
        session.csrf,
      )
      setSuccess((demo ? '模拟' : '') + '维护模式已' + (response.enabled ? '开启' : '关闭'))
      await load(true)
    } catch (e) {
      await load(true)
      failed(e)
    } finally {
      showChange(null)
      setSending(false)
    }
  }

  const unavailable = snap?.services.filter((s) => s.status !== 'retired' && s.status !== 'ok').length ?? 0
  const pendingProposals = ops?.outcomes.pending_replan_proposals ?? 0

  return (
    <div className={'layout' + (menu ? ' mobile-open' : '')}>
      {menu && <button className="scrim" aria-label="收起菜单" onClick={() => open(false)} />}
      <aside className="sidebar" id="navigation">
        <Brand />
        <nav aria-label="主菜单">
          {pages.map(([p, name, Icon, section]) => (
            <div key={p}>
              {section && <small>{section}</small>}
              <a href={'#' + p} onClick={() => open(false)} aria-current={p === id ? 'page' : undefined}>
                <Icon size={18} />
                <span>{name}</span>
                {p === 'tasks' && pendingProposals > 0 && <em>{pendingProposals}</em>}
                {p === 'tools' && !!snap?.alerts.length && <em>{snap.alerts.length}</em>}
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
            {demo ? '演示会话' : session.writable ? '操作员（可写）' : '只读会话'}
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
      <div className="content">
        <header className="topbar">
          <button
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
          <span className="updated">
            {snap
              ? '更新于 ' + new Date(snap.at * 1000).toLocaleTimeString('zh-CN', { hour12: false })
              : '正在连接'}
          </span>
          <button
            className="btn refresh"
            aria-label="刷新数据"
            title="刷新数据 · 每 30 秒自动更新"
            disabled={busy}
            onClick={() => {
              setSuccess('')
              void load(true)
            }}
          >
            <RefreshCw size={16} className={busy ? 'rotate' : ''} />
          </button>
        </header>
        <main>
          <div className="heading">
            <h1>{label}</h1>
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
          {error && (
            <div role="alert" className="banner">
              <CircleAlert size={17} />
              {error}
              {data ? '，当前为上次成功读取的快照' : ''}
              <button onClick={() => void load(true)}>重试</button>
            </div>
          )}
          {!error && snap && Date.now() / 1000 - snap.at > 90 && (
            <div role="alert" className="banner">
              <CircleAlert size={17} />
              快照已超过 90 秒，请刷新并检查采集服务。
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
          {(snap?.maintenance || unavailable > 0) && (
            <div className="banner">
              <CircleAlert size={17} />
              {snap?.maintenance ? '维护模式已开启' : unavailable + ' 个数据源未能读取'}
              {id !== 'tools' && <a href="#tools">查看运维</a>}
            </div>
          )}
          {id !== 'points' && !result && !error && (
            <div role="status" className="empty panel">
              正在读取指标…
            </div>
          )}
          {id === 'points' && <PointsPage session={session} onAuthLost={exit} />}
          {result && (
            <>
              {id === 'home' && <Home {...result} />}
              {id === 'usage' && <Usage {...result} />}
              {id === 'fleet' && <Fleet data={result.data} ops={result.ops} />}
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
                <Tools data={result.data} ops={result.ops} session={session} onChange={showChange} />
              )}
              {id === 'audit' && <AuditLog data={result.data} />}
            </>
          )}
          <footer>
            {demo ? '演示数据 · 未连接线上服务' : '数据来自已配置的 ProofMesh Host'}
            <span>30 秒自动刷新</span>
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
