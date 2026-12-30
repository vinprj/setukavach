'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Compass, X } from 'lucide-react'
import type { TourStep } from '@/lib/tour-steps'

interface TargetRect {
  top: number
  left: number
  width: number
  height: number
}

export function DemoTour({
  steps,
  storageKey,
  open,
  onOpenChange,
  autoStart = false,
  forceStart = false,
}: {
  steps: TourStep[]
  storageKey: string
  open: boolean
  onOpenChange: (next: boolean) => void
  autoStart?: boolean
  forceStart?: boolean
}) {
  const [stepIndex, setStepIndex] = useState(0)
  const [rect, setRect] = useState<TargetRect | null>(null)

  const finishTour = useCallback(() => {
    try {
      localStorage.setItem(storageKey, 'true')
    } catch {
      // Ignore storage errors
    }
    onOpenChange(false)
    setStepIndex(0)
  }, [onOpenChange, storageKey])

  // Auto-open once for first-time visitors (or always when forceStart=true e.g. ?tour=1).
  useEffect(() => {
    if (forceStart) {
      setStepIndex(0)
      onOpenChange(true)
      return
    }
    if (!autoStart) return
    try {
      if (localStorage.getItem(storageKey) !== 'true') {
        const timer = window.setTimeout(() => {
          setStepIndex(0)
          onOpenChange(true)
        }, 350)
        return () => window.clearTimeout(timer)
      }
    } catch {
      // Ignore storage errors
    }
  }, [autoStart, forceStart, onOpenChange, storageKey])

  const activeStep = steps[stepIndex]

  const measureTarget = useCallback(() => {
    if (!open || !activeStep?.target) {
      setRect(null)
      return
    }
    const el = document.querySelector<HTMLElement>(`[data-tour="${activeStep.target}"]`)
    if (!el) {
      setRect(null)
      return
    }
    const bounds = el.getBoundingClientRect()
    if (bounds.width === 0 || bounds.height === 0) {
      setRect(null)
      return
    }
    const pad = 6
    setRect({
      top: Math.max(4, bounds.top - pad),
      left: Math.max(4, bounds.left - pad),
      width: Math.min(window.innerWidth - 8, bounds.width + pad * 2),
      height: Math.min(window.innerHeight - 8, bounds.height + pad * 2),
    })
  }, [activeStep, open])

  // Scroll target into view and keep spotlight aligned on resize/scroll.
  useEffect(() => {
    if (!open) return
    if (activeStep?.target) {
      const el = document.querySelector<HTMLElement>(`[data-tour="${activeStep.target}"]`)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
      }
    }
    const t = window.setTimeout(measureTarget, 220)
    measureTarget()
    window.addEventListener('resize', measureTarget)
    window.addEventListener('scroll', measureTarget, true)
    return () => {
      window.clearTimeout(t)
      window.removeEventListener('resize', measureTarget)
      window.removeEventListener('scroll', measureTarget, true)
    }
  }, [activeStep, measureTarget, open])

  // Keyboard shortcuts: Esc, ArrowLeft, ArrowRight.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        finishTour()
      } else if (e.key === 'ArrowRight') {
        setStepIndex((i) => Math.min(steps.length - 1, i + 1))
      } else if (e.key === 'ArrowLeft') {
        setStepIndex((i) => Math.max(0, i - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [finishTour, open, steps.length])

  if (!open || !activeStep) return null

  const isFirst = stepIndex === 0
  const isLast = stepIndex === steps.length - 1
  const progressPct = Math.round(((stepIndex + 1) / steps.length) * 100)

  // Smart vertical card placement so it stays clear of the spotlighted target when possible.
  const placeTop = rect !== null && rect.top > window.innerHeight * 0.55

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Demo tour step ${stepIndex + 1} of ${steps.length}: ${activeStep.title}`}
      data-testid="demo-tour-overlay"
      className="fixed inset-0 z-[70] pointer-events-auto"
    >
      {/* Subtle backdrop — click outside to skip */}
      <div
        className="fixed inset-0 bg-slate-950/45 backdrop-blur-[1.5px] transition-opacity"
        onClick={finishTour}
      />

      {/* Spotlight ring around target element */}
      {rect && (
        <div
          aria-hidden="true"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
          className="pointer-events-none fixed rounded-2xl ring-[3px] ring-[var(--accent)] shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] transition-all duration-300 ease-[var(--ease-expressive)]"
        />
      )}

      {/* Floating Tour Card */}
      <div
        className={`fixed left-1/2 z-[75] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 animate-panel-in rounded-3xl border border-[var(--accent-border)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4 ${
          rect
            ? placeTop
              ? 'top-6 sm:top-8'
              : 'bottom-5 sm:bottom-7'
            : 'top-1/2 -translate-y-1/2'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-ink)]">
              <Compass className="h-3.5 w-3.5" />
              {activeStep.eyebrow} · {stepIndex + 1}/{steps.length}
            </div>
            <h2 className="text-base font-bold tracking-tight text-[var(--text-primary)]">
              {activeStep.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={finishTour}
            aria-label="Close demo tour"
            className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-low)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-[var(--text-secondary)] sm:text-[13px]">
          {activeStep.body}
        </p>

        {/* Inner-workings pipeline strip */}
        {activeStep.pipeline && activeStep.pipeline.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-[var(--md-surface-container-low)] p-3">
            {activeStep.pipeline.map((node, idx) => (
              <React.Fragment key={node}>
                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]">
                  {node}
                </span>
                {idx < activeStep.pipeline!.length - 1 && (
                  <span aria-hidden="true" className="text-[11px] text-[var(--accent)]">
                    →
                  </span>
                )}
              </React.Fragment>
            ))}
          </div>
        )}

        {activeStep.hint && (
          <p className="rounded-xl bg-[var(--accent-soft)]/55 px-3 py-2 text-[11px] leading-relaxed text-[var(--accent-ink)]">
            {activeStep.hint}
          </p>
        )}

        {/* Progress track */}
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--md-surface-container-high)]">
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-300 ease-[var(--ease-expressive)]"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={finishTour}
            className="rounded-full px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-low)] hover:text-[var(--text-primary)]"
          >
            Skip tour
          </button>

          <div className="flex items-center gap-2">
            {!isFirst && (
              <button
                type="button"
                onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--md-surface-container-low)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back
              </button>
            )}
            <button
              type="button"
              data-testid="demo-tour-next-btn"
              onClick={() => (isLast ? finishTour() : setStepIndex((i) => i + 1))}
              className="m3-morph-btn inline-flex items-center gap-1.5 bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)]"
            >
              {isLast ? 'Done' : 'Next'}
              {!isLast && <ArrowRight className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
