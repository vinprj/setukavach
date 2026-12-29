'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Check, Moon, Palette, Sun } from 'lucide-react'
import { useDemo } from '@/components/DemoContext'
import { ACCENT_THEMES, type AccentThemeId } from '@/lib/appearance'

/**
 * Material 3 Expressive connected button group pairing the color palette picker
 * (all 6 M3 accent themes) with the light/dark theme toggle.
 */
export function ThemeControlGroup() {
  const { theme, toggleTheme, accent, setAccent, showToast } = useDemo()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const activePalette = ACCENT_THEMES.find((t) => t.id === accent) ?? ACCENT_THEMES[0]
  const activeSwatch = theme === 'dark' ? activePalette.swatchDark : activePalette.swatchLight

  useEffect(() => {
    if (!open) return
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [open])

  const handleSelectAccent = (id: AccentThemeId, name: string) => {
    setAccent(id)
    setOpen(false)
    showToast(`Theme color: ${name}`, 'default')
  }

  return (
    <div ref={containerRef} className="relative">
      {/* M3 Expressive Connected Button Group */}
      <div
        role="group"
        aria-label="Theme color and appearance controls"
        className="inline-flex h-9 items-center gap-[2px]"
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`Change M3 theme color (current: ${activePalette.name})`}
          title={`Color theme: ${activePalette.name}`}
          className={`m3-pressable inline-flex h-9 items-center gap-1.5 rounded-l-full rounded-r-md px-3 text-xs font-medium transition-colors ${
            open
              ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
              : 'bg-[var(--md-surface-container-low)] text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-high)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span
            className="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/25"
            style={{ backgroundColor: activeSwatch }}
            aria-hidden="true"
          />
          <Palette className="h-3.5 w-3.5 shrink-0" />
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="m3-pressable inline-flex h-9 w-10 items-center justify-center rounded-l-md rounded-r-full bg-[var(--md-surface-container-low)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--md-surface-container-high)] hover:text-[var(--text-primary)]"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </div>

      {/* M3 Accent Palette Popover */}
      {open && (
        <div
          role="menu"
          aria-label="Material 3 color palettes"
          className="absolute right-0 z-40 mt-2 w-60 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 shadow-xl"
        >
          <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
            Material 3 Color Theme
          </div>
          <div className="space-y-0.5">
            {ACCENT_THEMES.map((item) => {
              const selected = item.id === accent
              const swatch = theme === 'dark' ? item.swatchDark : item.swatchLight
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onClick={() => handleSelectAccent(item.id, item.name)}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                    selected
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--md-surface-container-low)]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="h-4 w-4 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/25"
                      style={{ backgroundColor: swatch }}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold leading-tight">
                        {item.name}
                      </span>
                      <span className="block truncate text-[10px] opacity-75">
                        {item.mood}
                      </span>
                    </span>
                  </span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
