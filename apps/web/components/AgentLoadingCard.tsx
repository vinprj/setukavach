'use client'

import React from 'react'
import { Loader2 } from 'lucide-react'

export function AgentLoadingCard({
  title,
  subtitle,
  testId,
}: {
  title: string
  subtitle?: string
  testId?: string
}) {
  return (
    <div
      data-testid={testId}
      role="status"
      aria-live="polite"
      className="animate-panel-in rounded-2xl border border-[var(--accent-border)] bg-[var(--bg-surface)] p-5 space-y-4"
    >
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-ink)]">
          <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2.2} />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-[var(--text-primary)]">{title}</span>
            <span className="inline-flex items-center gap-1" aria-hidden="true">
              <span className="animate-dot-1 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              <span className="animate-dot-2 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              <span className="animate-dot-3 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
            </span>
          </div>
          {subtitle && (
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="space-y-2 pt-0.5" aria-hidden="true">
        <div className="animate-shimmer h-3 w-11/12 rounded-full" />
        <div className="animate-shimmer h-3 w-3/4 rounded-full" />
      </div>
    </div>
  )
}
