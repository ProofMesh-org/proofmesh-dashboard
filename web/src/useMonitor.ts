import { useEffect, useRef, useState } from 'react'
import { api, errorMessage, Failure } from './api'
import { hasOverview, hasSummary } from './monitor'
import type { OpsSummary, Overview } from './types'

export function useMonitor(hours: number, exit: () => void) {
  const [result, setResult] = useState<{ data: Overview; hours: number }>()
  const [summary, setSummary] = useState<{ data: OpsSummary; readAt: number }>()
  const [overviewError, setOverviewError] = useState('')
  const [summaryError, setSummaryError] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now)
  const sequence = useRef(0)
  const pending = useRef(false)
  const summaryFor = useRef<number | null>(null)
  const previousHours = useRef(hours)
  const mounted = useRef(false)

  async function load(force = false, rangeOnly = false) {
    if (!mounted.current) return
    const request = ++sequence.current
    pending.current = true
    setBusy(true)
    try {
      // A forced overview read can collect a new sample. The summary reads the
      // server's latest sample and has no timestamp of its own.
      const data = await api<Overview>('overview?hours=' + hours + (force ? '&refresh=true' : ''))
      if (request !== sequence.current) return
      if (!hasOverview(data)) throw new Failure('概览响应不完整')
      setResult({ data, hours })
      setOverviewError('')
      setNow(Date.now())
      if (rangeOnly && summaryFor.current === data.snapshot.at) return
      try {
        const ops = await api<OpsSummary>('ops/summary')
        if (request !== sequence.current) return
        if (!hasSummary(ops)) throw new Failure('摘要响应不完整')
        summaryFor.current = data.snapshot.at
        setSummary({ data: ops, readAt: Date.now() / 1000 })
        setSummaryError('')
      } catch (error) {
        if (request !== sequence.current) return
        if (error instanceof Failure && error.status === 401) return exit()
        summaryFor.current = null
        setSummary(undefined)
        setSummaryError(errorMessage(error))
      }
    } catch (error) {
      if (request !== sequence.current) return
      if (error instanceof Failure && error.status === 401) return exit()
      if (error instanceof Failure && error.status === 403) {
        setResult(undefined)
        setSummary(undefined)
        summaryFor.current = null
        setSummaryError('')
      }
      setOverviewError(errorMessage(error))
    } finally {
      if (request === sequence.current) {
        pending.current = false
        setBusy(false)
        setNow(Date.now())
      }
    }
  }

  useEffect(() => {
    mounted.current = true
    void load(false, previousHours.current !== hours)
    previousHours.current = hours
    const tick = () => {
      if (document.hidden) return
      setNow(Date.now())
      if (!pending.current) void load()
    }
    const timer = setInterval(tick, 30000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      mounted.current = false
      sequence.current++
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [hours])

  return { result, summary, overviewError, summaryError, busy, now, load }
}
