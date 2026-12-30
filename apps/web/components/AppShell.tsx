'use client'

import React, { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  Columns3,
  Compass,
  FileText,
  FlaskConical,
  Home,
  Inbox,
  KeyRound,
  LogOut,
  Menu,
  MessageSquare,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react'
import { isShelllessPath } from '@/lib/auth-constants'
import { getHealthSummary } from '@/lib/plain-language'
import { BackButton } from './BackButton'
import { useDemo } from './DemoContext'
import { DemoSwitcher } from './DemoSwitcher'
import { DemoTour } from './DemoTour'
import { NavigationHistoryProvider } from './NavigationHistoryProvider'
import { HealthIcon, StatusBadge } from './StatusBadge'
import { ThemeControlGroup } from './ThemeControlGroup'
import { CONSOLE_TOUR_STEPS, CONSOLE_TOUR_STORAGE_KEY } from '@/lib/tour-steps'

const SIDEBAR_STORAGE_KEY = 'setukavach_sidebar_collapsed'

const NAV_SECTIONS = [
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      { href: '/overview', label: 'Overview', shortLabel: 'Overview', icon: Home },
      { href: '/ops', label: 'Kavach Command', shortLabel: 'Command', icon: Inbox },
      { href: '/sandbox', label: 'Privacy Sandbox', shortLabel: 'Sandbox', icon: FlaskConical },
      { href: '/chat', label: 'Setu Chat', shortLabel: 'Setu Chat', icon: MessageSquare },
      { href: '/compare', label: 'Compare Models', shortLabel: 'Compare', icon: Columns3 },
    ],
  },
  {
    id: 'governance',
    label: 'Agents & Rules',
    items: [
      { href: '/agents', label: 'Tune Agents', shortLabel: 'Agents', icon: SlidersHorizontal },
      { href: '/policies', label: 'Rules & Policies', shortLabel: 'Policies', icon: BookOpen },
      { href: '/evals', label: 'Safety Checks', shortLabel: 'Checks', icon: CheckCircle2 },
      { href: '/audit', label: 'Activity Log', shortLabel: 'Activity', icon: FileText },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    items: [
      { href: '/usage', label: 'Usage & Quotas', shortLabel: 'Usage', icon: BarChart3 },
      { href: '/integrations', label: 'API & Connections', shortLabel: 'API', icon: KeyRound },
      { href: '/account', label: 'Account & Team', shortLabel: 'Team', icon: Users },
      { href: '/appearance', label: 'Appearance', shortLabel: 'Theme', icon: Palette },
    ],
  },
]

const ALL_NAV = NAV_SECTIONS.flatMap((section) => section.items)

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { profile, health, refreshHealth } = useDemo()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [tourOpen, setTourOpen] = useState(false)

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('tour') === '1') {
        setTourOpen(true)
        params.delete('tour')
        const qs = params.toString()
        const cleanUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`
        window.history.replaceState({}, '', cleanUrl)
      }
    } catch {
      // Ignore URL errors
    }
  }, [pathname])

  const handleSignOut = async () => {
    try {
      await fetch('/api/demo/exit', { method: 'POST' })
    } finally {
      router.push('/')
      router.refresh()
    }
  }

  useEffect(() => {
    try {
      if (localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true') {
        setCollapsed(true)
      }
    } catch {
      // Ignore storage errors
    }
  }, [])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next))
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }

  const summary = getHealthSummary(health)
  const needsAttention = health !== null && health.mode !== 'live'

  const currentNav =
    ALL_NAV.find((item) => (item.href === '/' ? pathname === '/' : pathname.startsWith(item.href))) ??
    ALL_NAV[0]

  if (isShelllessPath(pathname)) {
    return <>{children}</>
  }

  return (
    <NavigationHistoryProvider>
    <div className="flex min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Desktop M3 Expressive Navigation Drawer / Rail */}
      <aside
        data-tour="sidebar"
        className={`hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:shrink-0 lg:flex-col lg:overflow-y-auto bg-[var(--md-surface-container-low)] border-r border-[var(--border-subtle)] transition-[width] duration-250 ease-[var(--ease-expressive)] ${
          collapsed ? 'lg:w-[88px]' : 'lg:w-[236px]'
        }`}
      >
        <div
          className={`flex h-16 items-center ${
            collapsed ? 'justify-center px-2' : 'gap-3 px-5'
          }`}
        >
          <div className="m3-shape-mark flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent)] text-[var(--accent-on)]">
            <ShieldCheck className="h-5 w-5" strokeWidth={2.2} />
          </div>
          {!collapsed && (
            <span className="truncate text-base font-bold tracking-tight">SetuKavach</span>
          )}
        </div>

        <nav
          aria-label="Main navigation"
          className={`flex-1 overflow-y-auto py-2 ${collapsed ? 'space-y-2 px-1.5' : 'space-y-4 px-3'}`}
        >
          {NAV_SECTIONS.map((section, idx) => (
            <div
              key={section.id}
              className={
                idx > 0
                  ? collapsed
                    ? 'border-t border-[var(--border-subtle)] pt-2 space-y-1'
                    : 'border-t border-[var(--border-subtle)] pt-3 space-y-0.5'
                  : collapsed
                    ? 'space-y-1'
                    : 'space-y-0.5'
              }
            >
              {!collapsed && (
                <div className="px-4 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  {section.label}
                </div>
              )}
              {section.items.map((item) => {
                const Icon = item.icon
                const active =
                  item.href === '/' ? pathname === '/' : pathname.startsWith(item.href)
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    title={collapsed ? item.label : undefined}
                    aria-label={collapsed ? item.label : undefined}
                    className={`m3-pressable flex items-center transition-all duration-200 ease-[var(--ease-expressive)] ${
                      collapsed
                        ? 'flex-col justify-center gap-1 rounded-2xl px-1 py-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        : `gap-3 rounded-full px-4 py-2 text-[13px] ${
                            active
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] font-semibold'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-high)] hover:text-[var(--text-primary)]'
                          }`
                    }`}
                  >
                    {collapsed ? (
                      <>
                        <span
                          className={`flex h-8 w-12 items-center justify-center rounded-full transition-colors duration-200 ${
                            active
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                              : 'hover:bg-[var(--md-surface-container-high)]'
                          }`}
                        >
                          <Icon
                            className="h-[18px] w-[18px] shrink-0"
                            strokeWidth={active ? 2.2 : 1.9}
                          />
                        </span>
                        <span
                          className={`max-w-full truncate text-center text-[10px] leading-tight ${
                            active
                              ? 'font-semibold text-[var(--accent-ink)]'
                              : 'font-medium text-[var(--text-secondary)]'
                          }`}
                        >
                          {item.shortLabel}
                        </span>
                      </>
                    ) : (
                      <>
                        <Icon
                          className={`h-[17px] w-[17px] shrink-0 ${
                            active ? 'text-[var(--accent-ink)]' : 'opacity-80'
                          }`}
                          strokeWidth={active ? 2.2 : 1.9}
                        />
                        <span className="truncate">{item.label}</span>
                      </>
                    )}
                  </Link>
                )
              })}
            </div>
          ))}
        </nav>

        {!collapsed && (
          <div className="m-3 rounded-2xl bg-[var(--bg-surface)] p-4 space-y-1">
            <div className="text-[11px] font-medium text-[var(--text-secondary)]">Viewing as</div>
            <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
              {profile.tenantName}
            </div>
            <div className="truncate text-[11px] text-[var(--text-secondary)]">
              {profile.roleLabel}
            </div>
            <p className="pt-2 text-[11px] leading-snug text-[var(--text-secondary)]">
              All sample names and IDs are fictional.
            </p>
          </div>
        )}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative flex w-72 max-w-[84vw] flex-col rounded-r-3xl bg-[var(--md-surface-container-low)] p-3">
            <div className="flex h-14 items-center justify-between px-2">
              <div className="flex items-center gap-2.5">
                <div className="m3-shape-mark flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--accent-on)]">
                  <ShieldCheck className="h-4 w-4" strokeWidth={2.2} />
                </div>
                <span className="text-[15px] font-bold tracking-tight">SetuKavach</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="rounded-full p-2 text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-high)]"
                aria-label="Close navigation menu"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav aria-label="Mobile navigation" className="mt-2 flex-1 space-y-4 overflow-y-auto">
              {NAV_SECTIONS.map((section) => (
                <div key={section.id} className="space-y-1">
                  <div className="px-4 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    {section.label}
                  </div>
                  {section.items.map((item) => {
                    const Icon = item.icon
                    const active =
                      item.href === '/' ? pathname === '/' : pathname.startsWith(item.href)
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={() => setMobileOpen(false)}
                        className={`flex items-center gap-3 rounded-full px-4 py-2 text-sm ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)] font-semibold'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-high)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{item.label}</span>
                      </Link>
                    )
                  })}
                </div>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-full p-2 text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-low)] lg:hidden"
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={toggleCollapsed}
              className="hidden m3-pressable h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-low)] hover:text-[var(--text-primary)] lg:inline-flex"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? (
                <PanelLeftOpen className="h-[18px] w-[18px]" />
              ) : (
                <PanelLeftClose className="h-[18px] w-[18px]" />
              )}
            </button>
            <BackButton />
            <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
              {currentNav.label}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {needsAttention && (
              <button
                type="button"
                onClick={() => refreshHealth()}
                className="hidden sm:inline-flex items-center transition-opacity hover:opacity-80"
                title="Re-check whether local services are running"
              >
                <StatusBadge
                  tone={health.mode === 'partial' ? 'sky' : 'amber'}
                  icon={<HealthIcon ok={health.mode === 'partial'} warning={health.mode === 'demo'} />}
                >
                  {summary.modeLabel}
                </StatusBadge>
              </button>
            )}

            <div data-tour="demo-switcher">
              <DemoSwitcher />
            </div>

            <ThemeControlGroup />

            {pathname !== '/sandbox' && (
              <button
                type="button"
                data-testid="start-console-tour-btn"
                onClick={() => setTourOpen(true)}
                className="m3-pressable inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:text-[var(--text-primary)]"
                title="Take interactive demo tour"
                aria-label="Take interactive demo tour"
              >
                <Compass className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span className="hidden sm:inline">Tour</span>
              </button>
            )}

            <button
              type="button"
              data-tour="exit-btn"
              onClick={handleSignOut}
              className="m3-pressable inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-low)] hover:text-[var(--text-primary)]"
              title="Sign out / exit demo"
              aria-label="Sign out or exit demo"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Exit</span>
            </button>
          </div>
        </header>

        <main data-tour="main-content" className="mx-auto w-full max-w-[1160px] flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
          {children}
        </main>
      </div>
    </div>
    <DemoTour
      steps={CONSOLE_TOUR_STEPS}
      storageKey={CONSOLE_TOUR_STORAGE_KEY}
      open={tourOpen}
      onOpenChange={setTourOpen}
    />
    </NavigationHistoryProvider>
  )
}
