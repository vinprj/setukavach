'use client'

import React from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

export function BackButton({
  fallbackHref = '/',
  label = 'Back',
}: {
  fallbackHref?: string
  label?: string
}) {
  const router = useRouter()

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back()
      return
    }
    router.push(fallbackHref)
  }

  return (
    <button
      type="button"
      onClick={handleBack}
      aria-label={label}
      className="m3-pressable inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-high)]"
    >
      <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
      <span className="hidden sm:inline">{label}</span>
    </button>
  )
}
