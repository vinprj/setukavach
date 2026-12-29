'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FileText,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  ThumbsDown,
  ThumbsUp,
  User,
  UserCheck,
  Zap,
} from 'lucide-react'
import { AgentLoadingCard } from '@/components/AgentLoadingCard'
import { useDemo } from '@/components/DemoContext'
import { KavachHandoffFlow } from '@/components/KavachHandoffFlow'
import { MarkdownView } from '@/components/MarkdownView'
import { PageIntro } from '@/components/PageIntro'
import {
  riskTone,
  runStatusTone,
  SourceBanner,
  StatusBadge,
} from '@/components/StatusBadge'
import { TechnicalDetails } from '@/components/TechnicalDetails'
import { TraceTimeline } from '@/components/TraceTimeline'
import { apiFetch } from '@/lib/client-api'
import {
  getAutonomyLabel,
  getPendingToolLabel,
  getRiskLabel,
  getRunStatusLabel,
} from '@/lib/plain-language'
import { getCounterpartProfile } from '@/lib/tenants'
import type { AgentHandoff, AgentRun, Ticket } from '@/lib/types'

type QueueFilter = 'all' | 'signoff' | 'auto'

const CHANNEL_LABEL: Record<string, string> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  portal: 'Merchant Portal',
  webhook: 'Webhook',
  chat: 'Chat',
  dpdp_chat: 'Setu Chat',
}

export function KavachCommandView() {
  const { profile, setProfileById, agentConfig, agentConfigSource } = useDemo()
  const opsProfile = getCounterpartProfile(profile, 'agent')
  const managerProfile = getCounterpartProfile(profile, 'approver')
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [runs, setRuns] = useState<AgentRun[]>([])
  const [filter, setFilter] = useState<QueueFilter>('all')
  const [selectedTicketId, setSelectedTicketId] = useState<string>('')
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null)
  const [liveHandoffs, setLiveHandoffs] = useState<AgentHandoff[]>([])
  const [streaming, setStreaming] = useState(false)
  const [source, setSource] = useState<string>('live')
  const [loading, setLoading] = useState(true)
  const [triaging, setTriaging] = useState(false)
  const [deciding, setDeciding] = useState(false)
  const [comment, setComment] = useState('')
  const [feedback, setFeedback] = useState<{
    tone: 'emerald' | 'rose' | 'amber'
    text: string
  } | null>(null)
  const responseRef = useRef<HTMLDivElement>(null)

  const latestRunByTicket = useMemo(() => {
    const map = new Map<string, AgentRun>()
    for (const r of runs) {
      const existing = map.get(r.ticket_id)
      if (!existing || (r.created_at ?? '') >= (existing.created_at ?? '')) {
        map.set(r.ticket_id, r)
      }
    }
    return map
  }, [runs])

  const streamRunEvents = useCallback(
    async (runId: string) => {
      setLiveHandoffs([])
      setStreaming(true)
      try {
        const res = await apiFetch(
          `/api/runs/${encodeURIComponent(runId)}/stream?tenant_id=${encodeURIComponent(profile.tenantId)}`,
          profile
        )
        if (!res.ok || !res.body) return
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        const collected: AgentHandoff[] = []

        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const raw of lines) {
            const line = raw.trim()
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (!payload || payload === '[DONE]') continue
            try {
              const evt = JSON.parse(payload)
              if (evt.kind === 'handoff' && evt.handoff) {
                collected.push(evt.handoff as AgentHandoff)
                setLiveHandoffs([...collected])
              }
            } catch {
              // Ignore partial SSE frames
            }
          }
        }
      } catch {
        // Non-fatal: fall back to run snapshot handoffs already loaded
      } finally {
        setStreaming(false)
      }
    },
    [profile]
  )

  const loadWorkspace = useCallback(async () => {
    setLoading(true)
    setFeedback(null)
    try {
      const [tRes, rRes] = await Promise.all([
        apiFetch(`/api/tickets?tenant_id=${encodeURIComponent(profile.tenantId)}`, profile),
        apiFetch(`/api/runs?tenant_id=${encodeURIComponent(profile.tenantId)}`, profile),
      ])
      const tData = await tRes.json().catch(() => ({ tickets: [] }))
      const rData = await rRes.json().catch(() => ({ runs: [] }))
      const nextTickets: Ticket[] = Array.isArray(tData.tickets) ? tData.tickets : []
      const nextRuns: AgentRun[] = Array.isArray(rData.runs) ? rData.runs : []

      setTickets(nextTickets)
      setRuns(nextRuns)
      setSource(tData._source ?? rData._source ?? 'live')

      const firstId = nextTickets[0]?.id ?? ''
      setSelectedTicketId(firstId)
      const matching = firstId
        ? nextRuns.find((r) => r.ticket_id === firstId) ?? null
        : null
      setActiveRun(matching)
      setLiveHandoffs([])
    } catch {
      setFeedback({
        tone: 'rose',
        text: 'Could not load Kavach Command events. Check that ops-agent is running.',
      })
    } finally {
      setLoading(false)
    }
  }, [profile])

  useEffect(() => {
    loadWorkspace()
  }, [loadWorkspace])

  const counts = useMemo(() => {
    let signoff = 0
    let auto = 0
    let blocked = 0
    for (const t of tickets) {
      const r = latestRunByTicket.get(t.id)
      if (!r) continue
      if (r.status === 'interrupted') signoff += 1
      else if (r.autonomy_decision === 'auto_resolved') auto += 1
      else if (r.status === 'blocked') blocked += 1
    }
    return { total: tickets.length, signoff, auto, blocked }
  }, [tickets, latestRunByTicket])

  const filteredTickets = useMemo(() => {
    if (filter === 'all') return tickets
    return tickets.filter((t) => {
      const r = latestRunByTicket.get(t.id)
      if (filter === 'signoff') return r?.status === 'interrupted'
      if (filter === 'auto') {
        return r?.autonomy_decision === 'auto_resolved' || r?.autonomy_decision === 'read_only'
      }
      return true
    })
  }, [tickets, filter, latestRunByTicket])

  const selectedTicket = tickets.find((t) => t.id === selectedTicketId) ?? null

  const handleSelectTicket = (ticketId: string) => {
    setSelectedTicketId(ticketId)
    setFeedback(null)
    setComment('')
    setLiveHandoffs([])
    setActiveRun(latestRunByTicket.get(ticketId) ?? null)
  }

  const handleRunTriage = async () => {
    if (!selectedTicket) return
    setTriaging(true)
    setFeedback(null)
    requestAnimationFrame(() => {
      responseRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    try {
      const res = await apiFetch('/api/runs', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticket_id: selectedTicket.id,
          tenant_id: profile.tenantId,
        }),
      })
      const data = (await res.json()) as AgentRun & { error?: { message?: string } }
      if (!res.ok) {
        setFeedback({
          tone: 'rose',
          text: data.error?.message ?? `Analysis failed (HTTP ${res.status}).`,
        })
        return
      }
      setActiveRun(data)
      setRuns((prev) => [data, ...prev.filter((r) => r.run_id !== data.run_id)])
      setSource(data._source ?? source)
      void streamRunEvents(data.run_id)

      if (data.status === 'blocked') {
        setFeedback({
          tone: 'rose',
          text: 'Privacy Guard blocked unsafe instructions before any specialist desk ran.',
        })
      } else if (data.status === 'interrupted') {
        setFeedback({
          tone: 'amber',
          text: `Paused in Needs Sign-off: ${getPendingToolLabel(data.pending_action?.tool)}.`,
        })
      } else if (data.autonomy_decision === 'auto_resolved') {
        setFeedback({
          tone: 'emerald',
          text: 'Low-risk action resolved automatically under tiered autonomy.',
        })
      }
    } catch {
      setFeedback({ tone: 'rose', text: 'Could not run Kavach Command routing. Try again.' })
    } finally {
      setTriaging(false)
    }
  }

  const handleDecision = async (decision: 'approve' | 'reject') => {
    if (!activeRun) return
    setDeciding(true)
    setFeedback(null)
    try {
      const res = await apiFetch(
        `/api/runs/${encodeURIComponent(activeRun.run_id)}/resume`,
        profile,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision, comment: comment.trim() }),
        }
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const msg =
          data?.error?.message ??
          data?.detail?.message ??
          data?.detail ??
          `Denied (HTTP ${res.status})`
        setFeedback({
          tone: 'rose',
          text:
            res.status === 403
              ? 'Only an Approver manager can sign off. Switch role in the top bar.'
              : String(msg),
        })
        return
      }
      const updated = data as AgentRun
      setActiveRun(updated)
      setRuns((prev) => [updated, ...prev.filter((r) => r.run_id !== updated.run_id)])
      setComment('')
      setFeedback({
        tone: decision === 'approve' ? 'emerald' : 'amber',
        text:
          decision === 'approve'
            ? 'Signed off. Vaulted token resolved strictly at write time.'
            : 'Declined. No funds or customer records were changed.',
      })
    } catch {
      setFeedback({ tone: 'rose', text: 'Could not record manager decision.' })
    } finally {
      setDeciding(false)
    }
  }

  return (
    <div className="space-y-6 animate-enter">
      <SourceBanner source={source} />

      <PageIntro
        title="Kavach Command"
        description={`Live Indian fintech ops desk for ${profile.tenantName}. Watch Privacy Guard mask PII, route events to specialist desks, auto-resolve low-risk work, and pause high-risk payouts for manager sign-off.`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/agents?from=/ops"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Tune Agents
            </Link>
            <Link
              href="/policies"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            >
              <BookOpen className="h-3.5 w-3.5" />
              Rules
            </Link>
            <button
              type="button"
              onClick={loadWorkspace}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        }
      />

      {/* Compact Active Company Role & Agent Limits Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            {profile.tenantName}
          </span>
          <div className="inline-flex rounded-full border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] p-0.5">
            <button
              type="button"
              onClick={() => setProfileById(opsProfile.id)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                profile.role === 'agent'
                  ? 'bg-[var(--accent)] text-[var(--accent-on)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <User className="h-3 w-3" />
              Support Ops
            </button>
            <button
              type="button"
              onClick={() => setProfileById(managerProfile.id)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                profile.role === 'approver'
                  ? 'bg-[var(--accent)] text-[var(--accent-on)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <UserCheck className="h-3 w-3" />
              Manager
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <span>
            Auto-resolve:{' '}
            <strong className="text-[var(--text-primary)]">
              ₹{agentConfig.autoResolveLimitInr.toLocaleString('en-IN')}
            </strong>
          </span>
          <span className="opacity-40">·</span>
          <span>
            Manager sign-off:{' '}
            <strong className="text-[var(--text-primary)]">
              &gt; ₹{agentConfig.refundApprovalLimitInr.toLocaleString('en-IN')}
            </strong>
          </span>
          <span className="opacity-40">·</span>
          <span>
            Guard:{' '}
            <strong className="text-[var(--text-primary)]">
              {agentConfig.injectionThreshold.toFixed(2)}
            </strong>
          </span>
          <Link
            href="/agents?from=/ops"
            className="ml-1 inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-ink)] hover:brightness-95"
          >
            <SlidersHorizontal className="h-3 w-3" />
            Tune{agentConfigSource === 'live' ? ' (live)' : ''}
          </Link>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="text-xs text-[var(--text-secondary)]">Incoming events</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-[var(--text-primary)]">
            {counts.total}
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <Lock className="h-3.5 w-3.5 text-amber-600" />
            Needs Sign-off
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
            {counts.signoff}
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <Zap className="h-3.5 w-3.5 text-emerald-600" />
            Auto-resolved
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            {counts.auto}
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <ShieldAlert className="h-3.5 w-3.5 text-rose-600" />
            Blocked tricks
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-rose-600 dark:text-rose-400">
            {counts.blocked}
          </div>
        </div>
      </div>

      {/* Main Split War Room */}
      <div className="grid gap-5 lg:grid-cols-[330px_minmax(0,1fr)]">
        {/* Left: Incoming Events & Slim Needs Sign-off Split */}
        <aside className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', `All (${counts.total})`],
                ['signoff', `Sign-off (${counts.signoff})`],
                ['auto', `Auto (${counts.auto})`],
              ] as Array<[QueueFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
                  filter === key
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="max-h-[600px] space-y-2 overflow-y-auto pr-1">
            {loading ? (
              <div className="flex items-center justify-center py-10 text-xs text-[var(--text-secondary)]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading live events…
              </div>
            ) : filteredTickets.length === 0 ? (
              <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
                No events match this view yet.
              </p>
            ) : (
              filteredTickets.map((t) => {
                const run = latestRunByTicket.get(t.id)
                const selected = t.id === selectedTicketId
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => handleSelectTicket(t.id)}
                    className={`w-full rounded-xl border p-3 text-left transition-colors ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]/55'
                        : 'border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] hover:border-[var(--accent-border)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                        {CHANNEL_LABEL[t.channel] ?? t.channel}
                      </span>
                      {run && (
                        <StatusBadge tone={runStatusTone(run.status)}>
                          {getAutonomyLabel(
                            run.autonomy_decision ??
                              (run.status === 'interrupted' ? 'needs_signoff' : run.status)
                          )}
                        </StatusBadge>
                      )}
                    </div>
                    <div className="mt-1.5 line-clamp-2 text-xs font-semibold text-[var(--text-primary)]">
                      {t.subject}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                      <span className="font-mono">{t.id}</span>
                      {typeof t.amount_inr === 'number' && t.amount_inr > 0 && (
                        <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                          ₹{t.amount_inr.toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </aside>

        {/* Right: Live Handoff Canvas + Sign-off Desk */}
        <section ref={responseRef} className="min-w-0 space-y-4">
          {!selectedTicket ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-10 text-center text-xs text-[var(--text-secondary)]">
              Select an incoming event on the left to inspect or run Kavach Command.
            </div>
          ) : (
            <>
              {/* Event Header Card */}
              <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone="teal">
                        {CHANNEL_LABEL[selectedTicket.channel] ?? selectedTicket.channel}
                      </StatusBadge>
                      <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                        {selectedTicket.id}
                      </span>
                      {selectedTicket.status && (
                        <StatusBadge tone="zinc">
                          {selectedTicket.status.replace(/_/g, ' ')}
                        </StatusBadge>
                      )}
                    </div>
                    <h2 className="text-base font-semibold text-[var(--text-primary)]">
                      {selectedTicket.subject}
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={handleRunTriage}
                    disabled={triaging}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-on)] transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {triaging ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {activeRun ? 'Re-run desks' : 'Route via Kavach'}
                  </button>
                </div>

                <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] p-3 text-xs leading-relaxed text-[var(--text-primary)]">
                  {selectedTicket.body}
                </p>

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>
                    Auto-resolve limit:{' '}
                    <strong>₹{agentConfig.autoResolveLimitInr.toLocaleString('en-IN')}</strong>{' '}
                    (verified KYC, unflagged) · High-risk threshold:{' '}
                    <strong>₹{agentConfig.refundApprovalLimitInr.toLocaleString('en-IN')}</strong>
                  </span>
                </div>
              </div>

              {feedback && (
                <div
                  className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-medium ${
                    feedback.tone === 'emerald'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                      : feedback.tone === 'amber'
                        ? 'border-amber-500/35 bg-[var(--md-warn-container)] text-[var(--md-on-warn-container)]'
                        : 'border-rose-500/35 bg-[var(--md-error-container)] text-rose-900 dark:text-rose-200'
                  }`}
                >
                  {feedback.tone === 'emerald' ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{feedback.text}</span>
                </div>
              )}

              {triaging ? (
                <AgentLoadingCard
                  title="Routing across Kavach desks…"
                  subtitle="Privacy Guard masking PII → Command Router dispatching specialist → checking tiered autonomy."
                />
              ) : !activeRun ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-secondary)]">
                  Click <strong>Route via Kavach</strong> to watch the Privacy Guard, Command
                  Router, specialist desk, and Policy Gate process this event live.
                </div>
              ) : (
                <>
                  {/* Live Agent Handoff Graph */}
                  <KavachHandoffFlow
                    run={activeRun}
                    liveHandoffs={liveHandoffs}
                    streaming={streaming}
                  />

                  {/* Sign-off Desk (only when paused for human approval) */}
                  {activeRun.status === 'interrupted' && activeRun.pending_action && (
                    <div className="space-y-3 rounded-2xl border border-amber-500/40 bg-[var(--md-warn-container)] p-5 text-[var(--md-on-warn-container)]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <Lock className="h-4 w-4" />
                          <span>
                            Needs Sign-off: {getPendingToolLabel(activeRun.pending_action.tool)}
                          </span>
                        </div>
                        <StatusBadge tone={riskTone(activeRun.pending_action.risk_tier)}>
                          {getRiskLabel(activeRun.pending_action.risk_tier)}
                        </StatusBadge>
                      </div>

                      <p className="text-xs leading-relaxed opacity-90">
                        {activeRun.pending_action.policy_reason ??
                          activeRun.pending_action.policy_note ??
                          'Manager verification required before money or account details change.'}
                      </p>

                      {/* Opaque Zero-PII payload preview */}
                      <div className="rounded-xl border border-current/15 bg-black/5 px-3 py-2 font-mono text-[11px]">
                        {JSON.stringify(activeRun.pending_action.args)}
                      </div>

                      <input
                        type="text"
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        placeholder="Optional manager sign-off note…"
                        className="w-full rounded-xl border border-current/25 bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={deciding}
                          onClick={() => handleDecision('approve')}
                          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                          {profile.role === 'approver' ? 'Approve' : 'Approve (manager only)'}
                        </button>
                        <button
                          type="button"
                          disabled={deciding}
                          onClick={() => handleDecision('reject')}
                          className="inline-flex items-center gap-1.5 rounded-full border border-current/35 px-4 py-2 text-xs font-semibold hover:opacity-80 disabled:opacity-50"
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                          Decline
                        </button>
                        {profile.role !== 'approver' && (
                          <button
                            type="button"
                            onClick={() => setProfileById(managerProfile.id)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-soft)]"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            Switch to {profile.tenantName} Manager
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Draft Reply & Outcome */}
                  <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                        Customer-ready response
                      </h3>
                      <StatusBadge tone={runStatusTone(activeRun.status)}>
                        {getRunStatusLabel(activeRun.status)}
                      </StatusBadge>
                    </div>
                    <MarkdownView content={activeRun.draft_reply || 'No draft reply generated.'} />
                    {activeRun.decided_by && (
                      <p className="border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-secondary)]">
                        Decision recorded by <strong>{activeRun.decided_by}</strong>
                        {activeRun.decision_comment ? ` — “${activeRun.decision_comment}”` : ''}
                      </p>
                    )}
                  </div>

                  {/* Step Timeline & Masked Details */}
                  <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                        Desk trace
                      </h3>
                      <Link
                        href="/audit"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-ink)] hover:underline"
                      >
                        <FileText className="h-3 w-3" />
                        View Activity Log
                      </Link>
                    </div>
                    <TraceTimeline trace={activeRun.trace} />
                    <TechnicalDetails label="View masked context & run metadata">
                      <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {activeRun.redacted_context}
                      </pre>
                    </TechnicalDetails>
                  </div>
                </>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  )
}
