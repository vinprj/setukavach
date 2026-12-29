'use client'

import React from 'react'
import { ArrowLeft } from 'lucide-react'
import { useNavigationHistory } from './NavigationHistoryProvider'

export function BackButton() {
  const { backTarget, goBack } = useNavigationHistory()

  if (!backTarget) return null

  return (
    <button
      type="button"
      onClick={goBack}
      aria-label={`Back to ${backTarget.label}`}
      title={`Back to ${backTarget.label}`}
      className="m3-pressable inline-flex h-8 max-w-[180px] shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-high)] sm:max-w-[220px]"
    >
      <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
      <span className="hidden truncate sm:inline">{backTarget.label}</span>
    </button>
  )
}
