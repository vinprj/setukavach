'use client'

import React from 'react'
import { Lock, MessageSquare, Plus, ShieldCheck, Trash2, X } from 'lucide-react'
import type { ChatSession } from '@/lib/chat-protocol'

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return 'Now'
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h`
  const days = Math.floor(hrs / 24)
  return `${days}d`
}

export function ChatSessionsPanel({
  sessions,
  activeSessionId,
  tenantName,
  onSelect,
  onCreate,
  onDelete,
  onCloseMobile,
}: {
  sessions: ChatSession[]
  activeSessionId: string
  tenantName: string
  onSelect: (id: string) => void
  onCreate: () => void
  onDelete: (id: string) => void
  onCloseMobile?: () => void
}) {
  return (
    <aside className="flex h-full flex-col overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3.5">
        <div className="text-xs font-semibold text-[var(--text-primary)]">
          Threads ({sessions.length})
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCreate}
            className="m3-morph-btn inline-flex items-center gap-1 bg-[var(--accent)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)]"
          >
            <Plus className="h-3.5 w-3.5" />
            New chat
          </button>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close threads panel"
              className="rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-high)] lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto p-2.5">
        {sessions.map((session) => {
          const isActive = session.id === activeSessionId
          const hasPendingHitl = session.turns.some(
            (t) => t.pendingRun && !t.pendingRun.decision && t.pendingRun.status === 'interrupted'
          )
          const hasErasureTicket = session.turns.some((t) => Boolean(t.createdTicket))
          const turnCount = session.turns.filter((t) => t.role === 'user').length
          return (
            <div
              key={session.id}
              className={`group flex items-start gap-1.5 rounded-2xl px-3 py-2.5 transition-colors ${
                isActive
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--md-surface-container-high)]'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect(session.id)}
                className="min-w-0 flex-1 text-left"
              >
                <div className="flex items-center gap-1.5">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span className="truncate text-xs font-medium">{session.title}</span>
                </div>
                <div className="mt-1 flex items-center gap-2 pl-5 text-[10px] opacity-75">
                  <span>
                    {turnCount === 0
                      ? 'Empty'
                      : `${turnCount} prompt${turnCount === 1 ? '' : 's'}`}
                  </span>
                  <span>·</span>
                  <span>{formatRelativeTime(session.updatedAt)}</span>
                  {hasPendingHitl && (
                    <span
                      className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300"
                      title="Pending manager approval"
                    >
                      <Lock className="h-2.5 w-2.5" />
                    </span>
                  )}
                  {hasErasureTicket && !hasPendingHitl && (
                    <span
                      className="inline-flex items-center gap-0.5 text-[var(--accent)]"
                      title="Privacy deletion ticket created"
                    >
                      <ShieldCheck className="h-2.5 w-2.5" />
                    </span>
                  )}
                </div>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onDelete(session.id)
                }}
                aria-label={`Delete thread ${session.title}`}
                className="mt-0.5 shrink-0 rounded-full p-1 text-[var(--text-secondary)] opacity-0 transition-opacity hover:bg-rose-500/15 hover:text-rose-700 focus:opacity-100 group-hover:opacity-100 dark:hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          )
        })}
      </div>

      <div className="border-t border-[var(--border-subtle)] px-4 py-2.5 text-[10px] leading-relaxed text-[var(--text-secondary)]">
        Redacted-only browser threads scoped to <strong className="font-medium">{tenantName}</strong>.
      </div>
    </aside>
  )
}
