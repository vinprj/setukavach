'use client'

import React, { useState } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
  Radio,
  Scale,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from 'lucide-react'
import { StatusBadge } from '@/components/StatusBadge'
import { getAgentLabel, getAutonomyLabel, KAVACH_AGENT_META } from '@/lib/plain-language'
import type { AgentHandoff, AgentRun } from '@/lib/types'

interface KavachHandoffFlowProps {
  run: AgentRun
  liveHandoffs?: AgentHandoff[]
  streaming?: boolean
}

const LANE_ORDER = [
  'intake_guard',
  'supervisor',
  'specialist',
  'policy_gate',
  'executor',
] as const

export function KavachHandoffFlow({
  run,
  liveHandoffs,
  streaming = false,
}: KavachHandoffFlowProps) {
  const [showLog, setShowLog] = useState(true)
  const handoffs = liveHandoffs && liveHandoffs.length > 0 ? liveHandoffs : run.handoffs ?? []

  // Determine which specialist desk handled this event.
  const specialistId =
    handoffs.find(
      (h) =>
        h.to_agent === 'payments' ||
        h.to_agent === 'risk_fraud' ||
        h.to_agent === 'dpdp_compliance'
    )?.to_agent ??
    run.trace.find(
      (t) =>
        t.agent === 'payments' || t.agent === 'risk_fraud' || t.agent === 'dpdp_compliance'
    )?.agent ??
    'payments'

  const visited = new Set<string>(['intake_guard'])
  for (const h of handoffs) {
    visited.add(h.from_agent)
    visited.add(h.to_agent)
  }
  for (const t of run.trace) {
    if (t.agent) visited.add(t.agent)
    if (t.handoff_to) visited.add(t.handoff_to)
  }
  if (run.status === 'blocked') visited.add('intake_guard')

  const autonomyTone =
    run.autonomy_decision === 'auto_resolved'
      ? 'emerald'
      : run.autonomy_decision === 'needs_signoff'
        ? 'amber'
        : run.autonomy_decision === 'blocked'
          ? 'rose'
          : 'teal'

  const nodeState = (slot: (typeof LANE_ORDER)[number]) => {
    const id = slot === 'specialist' ? specialistId : slot
    if (run.status === 'blocked' && id === 'intake_guard') return 'blocked'
    if (run.status === 'interrupted' && id === 'policy_gate') return 'paused'
    if (run.status === 'completed' && visited.has(id)) return 'done'
    if (run.active_agent === id) return 'active'
    if (visited.has(id)) return 'done'
    return 'idle'
  }

  const renderIcon = (slot: (typeof LANE_ORDER)[number], state: string) => {
    if (state === 'blocked') return <ShieldAlert className="h-4 w-4" />
    if (state === 'paused') return <Lock className="h-4 w-4" />
    if (slot === 'intake_guard') return <ShieldCheck className="h-4 w-4" />
    if (slot === 'supervisor') return <Radio className="h-4 w-4" />
    if (slot === 'policy_gate') return <Scale className="h-4 w-4" />
    if (slot === 'executor') return <Zap className="h-4 w-4" />
    return <Sparkles className="h-4 w-4" />
  }

  return (
    <div className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            Live Agent Handoff Flow
          </span>
          {streaming && (
            <StatusBadge tone="teal">
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
                Streaming
              </span>
            </StatusBadge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={autonomyTone}>
            {getAutonomyLabel(run.autonomy_decision ?? (run.status === 'interrupted' ? 'needs_signoff' : run.status === 'blocked' ? 'blocked' : 'read_only'))}
          </StatusBadge>
          <Link
            href={`/agents?agent=${encodeURIComponent(specialistId)}&from=${encodeURIComponent('/ops')}`}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-2.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--md-surface-container)]"
          >
            <SlidersHorizontal className="h-3 w-3" />
            Tune {KAVACH_AGENT_META[specialistId]?.shortLabel ?? 'desk'}
          </Link>
          <span className="font-mono text-[10px] text-[var(--text-secondary)]">
            Zero-PII tokens only
          </span>
        </div>
      </div>

      {/* Horizontal Handoff Pipeline */}
      <div className="flex flex-col gap-2 md:flex-row md:items-stretch md:gap-1.5">
        {LANE_ORDER.map((slot, idx) => {
          const id = slot === 'specialist' ? specialistId : slot
          const meta = KAVACH_AGENT_META[id] ?? {
            label: getAgentLabel(id),
            shortLabel: getAgentLabel(id),
            role: '',
          }
          const state = nodeState(slot)
          const boxClass =
            state === 'blocked'
              ? 'border-rose-500/40 bg-[var(--md-error-container)] text-rose-900 dark:text-rose-200'
              : state === 'paused'
                ? 'border-amber-500/45 bg-[var(--md-warn-container)] text-[var(--md-on-warn-container)]'
                : state === 'done'
                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]/70 text-[var(--accent-ink)]'
                  : state === 'active'
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] text-[var(--text-secondary)] opacity-60'

          return (
            <React.Fragment key={slot}>
              <div
                className={`flex min-w-0 flex-1 flex-col justify-between rounded-xl border p-2.5 transition-all ${boxClass}`}
                title={meta.role}
              >
                <div className="flex items-center justify-between gap-1.5">
                  {renderIcon(slot, state)}
                  {state === 'done' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 opacity-80" />}
                </div>
                <div className="mt-2">
                  <div className="truncate text-[11px] font-semibold leading-tight">
                    {meta.shortLabel}
                  </div>
                  <div className="mt-0.5 line-clamp-1 text-[10px] opacity-80">
                    {state === 'paused'
                      ? 'Awaiting sign-off'
                      : state === 'blocked'
                        ? 'Blocked trick'
                        : state === 'done'
                          ? 'Done'
                          : state === 'active'
                            ? 'Working'
                            : 'Skipped'}
                  </div>
                </div>
              </div>
              {idx < LANE_ORDER.length - 1 && (
                <div className="hidden items-center justify-center text-[var(--text-secondary)] opacity-60 md:flex">
                  <ArrowRight className="h-3.5 w-3.5" />
                </div>
              )}
            </React.Fragment>
          )
        })}
      </div>

      {/* Expandable Zero-PII Handoff Ledger */}
      {handoffs.length > 0 && (
        <div className="border-t border-[var(--border-subtle)] pt-2.5">
          <button
            type="button"
            onClick={() => setShowLog((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-ink)]"
          >
            {showLog ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            Masked handoff trail ({handoffs.length})
          </button>
          {showLog && (
            <div className="mt-2 space-y-1.5">
              {handoffs.map((h, i) => (
                <div
                  key={`${h.from_agent}-${h.to_agent}-${i}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-3 py-2 text-[11px]"
                >
                  <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <span>{KAVACH_AGENT_META[h.from_agent]?.shortLabel ?? h.from_agent}</span>
                    <ArrowRight className="h-3 w-3 text-[var(--accent)]" />
                    <span>{KAVACH_AGENT_META[h.to_agent]?.shortLabel ?? h.to_agent}</span>
                  </div>
                  <p className="mt-0.5 text-[var(--text-secondary)]">{h.reason}</p>
                  {h.masked_summary && (
                    <p className="mt-1 font-mono text-[10px] text-[var(--accent-ink)]">
                      {h.masked_summary}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
