'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Moon, Palette, Sun } from 'lucide-react'
import { useDemo } from '@/components/DemoContext'
import { ACCENT_THEMES } from '@/lib/appearance'

/**
 * Material 3 Expressive connected button group (no dropdown):
 * - Left button cycles directly through all 6 M3 accent colors on tap.
 * - Right button toggles light/dark appearance.
 * Both react with coordinated width expansion, neighbor compression, and corner-radius morphing.
 */
export function ThemeControlGroup() {
  const { theme, toggleTheme, accent, setAccent, showToast } = useDemo()
  const [pressedSide, setPressedSide] = useState<'color' | 'mode' | null>(null)
  const timerRef = useRef<number | null>(null)

  const currentIdx = Math.max(
    0,
    ACCENT_THEMES.findIndex((t) => t.id === accent)
  )
  const activePalette = ACCENT_THEMES[currentIdx]
  const nextPalette = ACCENT_THEMES[(currentIdx + 1) % ACCENT_THEMES.length]
  const activeSwatch = theme === 'dark' ? activePalette.swatchDark : activePalette.swatchLight

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [])

  const triggerPulse = (side: 'color' | 'mode') => {
    setPressedSide(side)
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setPressedSide(null), 260)
  }

  const handleCycleColor = () => {
    triggerPulse('color')
    setAccent(nextPalette.id)
    showToast(`Color: ${nextPalette.name}`, 'default')
  }

  const handleToggleMode = () => {
    triggerPulse('mode')
    toggleTheme()
  }

  return (
    <div
      role="group"
      aria-label="Theme color and appearance controls"
      className="m3-btn-group"
    >
      <button
        type="button"
        onClick={handleCycleColor}
        data-pressed={pressedSide === 'color' ? 'true' : undefined}
        aria-label={`Cycle M3 color theme (current: ${activePalette.name}, next: ${nextPalette.name})`}
        title={`${activePalette.name} — tap for ${nextPalette.name}`}
        className="m3-btn-group-item m3-btn-group-start gap-1.5"
      >
        <span
          className="m3-btn-group-swatch h-3 w-3 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/25"
          style={{ backgroundColor: activeSwatch }}
          aria-hidden="true"
        />
        <Palette className="m3-btn-group-icon h-3.5 w-3.5 shrink-0" />
      </button>

      <button
        type="button"
        onClick={handleToggleMode}
        data-pressed={pressedSide === 'mode' ? 'true' : undefined}
        aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        className="m3-btn-group-item m3-btn-group-end"
      >
        {theme === 'dark' ? (
          <Sun className="m3-btn-group-icon h-4 w-4 shrink-0" />
        ) : (
          <Moon className="m3-btn-group-icon h-4 w-4 shrink-0" />
        )}
      </button>
    </div>
  )
}
