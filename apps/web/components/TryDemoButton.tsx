'use client'

import React, { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Play } from 'lucide-react'

export function TryDemoButton({
  next = '/ops',
  label = 'Try 1-click demo',
  variant = 'tonal',
  className = '',
}: {
  next?: string
  label?: string
  variant?: 'filled' | 'tonal' | 'outlined'
  className?: string
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleClick = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/demo/enter', { method: 'POST' })
      if (!res.ok) {
        setError('Could not start demo session.')
        setLoading(false)
        return
      }
      const sep = next.includes('?') ? '&' : '?'
      router.push(`${next}${sep}tour=1`)
      router.refresh()
    } catch {
      setError('Network error starting demo session.')
      setLoading(false)
    }
  }

  const variantClass =
    variant === 'filled'
      ? 'bg-[var(--accent)] text-[var(--accent-on)] hover:bg-[var(--accent-hover)]'
      : variant === 'outlined'
        ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--md-surface-container-low)]'
        : 'bg-[var(--accent-soft)] text-[var(--accent-ink)] hover:brightness-95 dark:hover:brightness-110'

  return (
    <div className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        data-testid="try-demo-btn"
        onClick={handleClick}
        disabled={loading}
        className={`m3-morph-btn inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold disabled:opacity-60 ${variantClass} ${className}`}
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Play className="h-4 w-4 fill-current" />
        )}
        {loading ? 'Opening demo…' : label}
      </button>
      {error && <span className="text-xs text-rose-600 dark:text-rose-400">{error}</span>}
    </div>
  )
}
