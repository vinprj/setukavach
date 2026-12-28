'use client'

import React, { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronRight, ExternalLink, RefreshCw } from 'lucide-react'
import { useDemo } from '@/components/DemoContext'
import { actionTone, entityTone, StatusBadge } from '@/components/StatusBadge'
import { apiFetch } from '@/lib/client-api'
import { getActionLabel, getEntityLabel } from '@/lib/plain-language'
import type { AuditEvent, AuditResponse } from '@/lib/types'

export function RecentActivityPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const { profile } = useDemo()
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const loadRecent = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch(
        `/api/audit?tenant_id=${encodeURIComponent(profile.tenantId)}&limit=10`,
        profile
      )
      const data = (await res.json().catch(() => ({ events: [] }))) as AuditResponse
      setEvents(Array.isArray(data.events) ? data.events : [])
    } catch {
      setEvents([])
    } finally {
      setLoading(false)
    }
  }, [profile])

  useEffect(() => {
    loadRecent()
  }, [loadRecent, refreshKey])

  return (
    <section className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Recent activity ({events.length})
          </h2>
          <p className="text-[11px] text-[var(--text-secondary)]">
            Click any row to double-check its redacted prompt, triggered rules, and tokenized AI
            reply.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadRecent}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <Link
            href="/audit"
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-ink)] transition-colors hover:brightness-95 dark:hover:brightness-110"
          >
            Full log
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      </div>

      {loading && events.length === 0 ? (
        <div className="px-5 py-8 text-center text-xs text-[var(--text-secondary)]">
          Loading recent activity…
        </div>
      ) : events.length === 0 ? (
        <div className="px-5 py-8 text-center text-xs text-[var(--text-secondary)]">
          No activity yet. Run a check or AI preview above to inspect entries here.
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)]">
          {events.map((ev) => {
            const counts = Object.entries(ev.entity_counts ?? {}).filter(([, n]) => (n ?? 0) > 0)
            const isExpanded = expandedId === ev.id
            const rules = ev.matched_rules ?? []
            return (
              <div key={ev.id}>
                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : ev.id)}
                  aria-expanded={isExpanded}
                  className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3 text-left text-xs transition-colors hover:bg-[var(--bg-muted)]/40"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                    )}
                    <span className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                      {new Date(ev.ts).toLocaleTimeString()}
                    </span>
                    <StatusBadge tone={actionTone(ev.action)}>
                      {getActionLabel(ev.action)}
                    </StatusBadge>
                    {counts.length === 0 ? (
                      <span className="text-[11px] text-[var(--text-secondary)]">No PII</span>
                    ) : (
                      counts.map(([k, v]) => (
                        <StatusBadge key={k} tone={entityTone(k)}>
                          {v} {getEntityLabel(k)}
                        </StatusBadge>
                      ))
                    )}
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--text-secondary)]">
                    <span>{ev.provider}</span>
                    <span className="tabular-nums">{ev.latency_ms.toFixed(1)} ms</span>
                  </div>
                </button>

                {isExpanded && (
                  <div className="space-y-3 border-t border-[var(--border-subtle)] bg-[var(--bg-muted)]/35 px-6 py-3.5">
                    <div className="space-y-1">
                      <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                        Redacted prompt (what the AI sees)
                      </div>
                      {ev.redacted_prompt ? (
                        <pre className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
                          {ev.redacted_prompt}
                        </pre>
                      ) : (
                        <p className="text-[11px] italic text-[var(--text-secondary)]">
                          No prompt preview saved (metadata-only mode).
                        </p>
                      )}
                    </div>

                    {ev.redacted_response && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                          AI reply (tokenized, pre-rehydration)
                        </div>
                        <pre className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
                          {ev.redacted_response}
                        </pre>
                      </div>
                    )}

                    {rules.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                          Triggered rules:
                        </span>
                        {rules.map((rule) => (
                          <StatusBadge key={rule} tone="rose">
                            <span className="font-mono text-[10px]">{rule}</span>
                          </StatusBadge>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
