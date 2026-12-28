'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertCircle,
  Check,
  ChevronDown,
  Cpu,
  Plus,
  Search,
  Server,
  Sparkles,
  X,
} from 'lucide-react'
import { StatusBadge } from '@/components/StatusBadge'
import type { LlmConnectionPayload } from '@/lib/llm-connections'

export interface CompareTarget {
  id: string
  label: string
  groupKey: string
  groupSubtitle?: string
  model: string
  provider: string
  connection?: LlmConnectionPayload
  missingKey?: boolean
}

interface CompareModelPickerProps {
  targets: CompareTarget[]
  selectedIds: string[]
  maxSlots?: number
  onChange: (nextIds: string[]) => void
}

const SLOT_LABELS = ['A', 'B', 'C'] as const

function providerLabel(provider: string): string {
  if (provider === 'default') return 'Gateway'
  if (provider === 'local') return 'Local'
  if (provider === 'openrouter') return 'OpenRouter'
  if (provider === 'sarvam') return 'Sarvam AI'
  return provider
}

function providerIcon(provider: string) {
  if (provider === 'default') return <Server className="h-3.5 w-3.5" />
  if (provider === 'local') return <Cpu className="h-3.5 w-3.5" />
  return <Sparkles className="h-3.5 w-3.5" />
}

export function CompareModelPicker({
  targets,
  selectedIds,
  maxSlots = 3,
  onChange,
}: CompareModelPickerProps) {
  const [openSlot, setOpenSlot] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (openSlot === null) return
    requestAnimationFrame(() => searchInputRef.current?.focus())
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpenSlot(null)
        setQuery('')
      }
    }
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenSlot(null)
        setQuery('')
      }
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [openSlot])

  const targetById = useMemo(
    () => new Map(targets.map((t) => [t.id, t])),
    [targets]
  )

  const groupedTargets = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = q
      ? targets.filter(
          (t) =>
            t.model.toLowerCase().includes(q) ||
            t.label.toLowerCase().includes(q) ||
            t.provider.toLowerCase().includes(q) ||
            (t.groupSubtitle ?? '').toLowerCase().includes(q)
        )
      : targets

    const groups = new Map<
      string,
      { key: string; label: string; subtitle?: string; provider: string; items: CompareTarget[] }
    >()
    for (const item of filtered) {
      const existing = groups.get(item.groupKey)
      if (existing) {
        existing.items.push(item)
      } else {
        groups.set(item.groupKey, {
          key: item.groupKey,
          label: item.label,
          subtitle: item.groupSubtitle,
          provider: item.provider,
          items: [item],
        })
      }
    }
    return Array.from(groups.values())
  }, [targets, query])

  const handleSelectForSlot = (slotIdx: number, targetId: string) => {
    const next = [...selectedIds]
    const existingIdx = next.indexOf(targetId)
    if (existingIdx !== -1 && existingIdx !== slotIdx) {
      // Swap slots if the user picks a model already assigned to another slot.
      const prevAtSlot = next[slotIdx]
      if (prevAtSlot) {
        next[existingIdx] = prevAtSlot
        next[slotIdx] = targetId
      }
      onChange(next)
    } else if (slotIdx < next.length) {
      next[slotIdx] = targetId
      onChange(next)
    } else {
      next.push(targetId)
      onChange(next.slice(0, maxSlots))
    }
    setOpenSlot(null)
    setQuery('')
  }

  const handleRemoveSlot = (slotIdx: number) => {
    if (selectedIds.length <= 1) return
    onChange(selectedIds.filter((_, i) => i !== slotIdx))
    if (openSlot === slotIdx) {
      setOpenSlot(null)
      setQuery('')
    }
  }

  const openPickerForSlot = (slotIdx: number) => {
    if (openSlot === slotIdx) {
      setOpenSlot(null)
      setQuery('')
      return
    }
    setQuery('')
    setOpenSlot(slotIdx)
  }

  const activeSlots = Array.from({ length: maxSlots }, (_, idx) => {
    const id = selectedIds[idx]
    return {
      idx,
      letter: SLOT_LABELS[idx] ?? String(idx + 1),
      target: id ? targetById.get(id) ?? null : null,
    }
  })

  return (
    <div ref={containerRef} className="relative space-y-2.5">
      <div className="grid gap-2.5 sm:grid-cols-3">
        {activeSlots.map(({ idx, letter, target }) => {
          const isOpen = openSlot === idx
          if (!target) {
            const firstEmptyIdx = selectedIds.length
            const disabled = idx > firstEmptyIdx
            return (
              <button
                key={`empty-${idx}`}
                type="button"
                disabled={disabled}
                onClick={() => openPickerForSlot(firstEmptyIdx)}
                className={`flex min-h-[76px] items-center justify-center gap-2 rounded-xl border border-dashed px-3.5 py-3 text-xs font-medium transition-colors ${
                  isOpen
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/60 text-[var(--accent-ink)]'
                    : disabled
                      ? 'cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-secondary)] opacity-50'
                      : 'border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:text-[var(--accent-ink)]'
                }`}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add model {letter}</span>
              </button>
            )
          }

          return (
            <div
              key={`${target.id}-${idx}`}
              className={`group flex min-h-[76px] flex-col justify-between rounded-xl border p-3 transition-colors ${
                isOpen
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                  : 'border-[var(--accent-border)] bg-[var(--md-surface-container-low)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-[var(--accent)] text-[10px] font-bold text-[var(--accent-on)]">
                    {letter}
                  </span>
                  <StatusBadge tone={target.missingKey ? 'amber' : target.provider === 'default' ? 'zinc' : 'teal'}>
                    {target.missingKey ? 'Key missing' : providerLabel(target.provider)}
                  </StatusBadge>
                </div>
                <div className="flex items-center gap-1">
                  {selectedIds.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveSlot(idx)}
                      aria-label={`Remove model ${letter}`}
                      className="rounded-md p-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => openPickerForSlot(idx)}
                className="mt-2 flex w-full items-center justify-between gap-2 text-left"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                    {target.model}
                  </div>
                  <div className="truncate text-[10px] text-[var(--text-secondary)]">
                    {target.label}
                  </div>
                </div>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform ${
                    isOpen ? 'rotate-180 text-[var(--accent)]' : ''
                  }`}
                />
              </button>
            </div>
          )
        })}
      </div>

      {/* Searchable Grouped Model Dropdown */}
      {openSlot !== null && (
        <div
          role="dialog"
          aria-label={`Choose model ${SLOT_LABELS[openSlot] ?? openSlot + 1}`}
          className="absolute left-0 right-0 z-30 mt-1 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl"
        >
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search models for slot ${SLOT_LABELS[openSlot] ?? openSlot + 1}…`}
              className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="rounded p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="max-h-72 space-y-3 overflow-y-auto p-3">
            {groupedTargets.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-secondary)]">
                No models match “{query}”.
              </div>
            ) : (
              groupedTargets.map((group) => (
                <div key={group.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                    <span className="inline-flex items-center gap-1.5 truncate">
                      {providerIcon(group.provider)}
                      {group.label}
                    </span>
                    {group.subtitle && (
                      <span className="truncate font-mono normal-case opacity-75">
                        {group.subtitle}
                      </span>
                    )}
                  </div>

                  {group.items.map((item) => {
                    const slotIdx = selectedIds.indexOf(item.id)
                    const isCurrent = slotIdx === openSlot
                    const isElsewhere = slotIdx !== -1 && slotIdx !== openSlot
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectForSlot(openSlot, item.id)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                          isCurrent
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{item.model}</div>
                          {item.missingKey && (
                            <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300">
                              <AlertCircle className="h-3 w-3" />
                              Re-enter API key on API &amp; Connections
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {isCurrent && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                          {isElsewhere && (
                            <span className="rounded bg-[var(--bg-muted)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                              Slot {SLOT_LABELS[slotIdx]} · swap
                            </span>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-3.5 py-2 text-[11px] text-[var(--text-secondary)]">
            <span>{targets.length} chat model{targets.length === 1 ? '' : 's'} available</span>
            <Link
              href="/integrations"
              className="font-semibold text-[var(--accent-ink)] hover:underline"
            >
              Add local or BYOK connection →
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
