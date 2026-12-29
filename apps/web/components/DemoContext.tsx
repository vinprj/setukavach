'use client'

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { M3Snackbar } from '@/components/m3/ExpressiveControls'
import {
  applySpecialistPatch,
  DEFAULT_AGENT_CONFIG,
  fromBackendAgentConfig,
  loadAgentConfig,
  normalizeAgentConfig,
  saveAgentConfig,
  toBackendAgentConfig,
  type AgentConfig,
  type SpecialistAgentConfig,
  type TunableAgentId,
} from '@/lib/agent-config'
import { apiFetch } from '@/lib/client-api'
import {
  ACCENT_STORAGE_KEY,
  applyAccentAttribute,
  applyMotionAttribute,
  DEFAULT_ACCENT,
  DEFAULT_MOTION,
  DEFAULT_THEME_MODE,
  isAccentTheme,
  isMotionScheme,
  isThemeMode,
  MOTION_STORAGE_KEY,
  resolveIsDark,
  THEME_MODE_STORAGE_KEY,
  type AccentThemeId,
  type MotionScheme,
  type ThemeMode,
} from '@/lib/appearance'
import {
  DEFAULT_DEMO_PROFILE,
  DEMO_PROFILE_COOKIE,
  DEMO_PROFILE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  getDemoProfileById,
} from '@/lib/tenants'
import type { DemoProfile, HealthResponse } from '@/lib/types'

interface ToastState {
  message: string
  tone: 'default' | 'success' | 'error'
}

interface DemoContextValue {
  profile: DemoProfile
  setProfileById: (id: DemoProfile['id']) => void
  theme: 'dark' | 'light'
  themeMode: ThemeMode
  setThemeMode: (mode: ThemeMode) => void
  toggleTheme: () => void
  accent: AccentThemeId
  setAccent: (accent: AccentThemeId) => void
  motion: MotionScheme
  setMotion: (motion: MotionScheme) => void
  health: HealthResponse | null
  healthLoading: boolean
  refreshHealth: () => Promise<void>
  agentConfig: AgentConfig
  agentConfigSource: 'live' | 'demo' | 'syncing'
  updateAgentConfig: (patch: Partial<AgentConfig>) => void
  updateSpecialistAgent: (agentId: TunableAgentId, patch: Partial<SpecialistAgentConfig>) => void
  resetAgentConfig: () => void
  showToast: (message: string, tone?: ToastState['tone']) => void
}

const DemoContext = createContext<DemoContextValue | undefined>(undefined)

function writeProfileCookie(id: string) {
  try {
    document.cookie = `${DEMO_PROFILE_COOKIE}=${encodeURIComponent(id)}; path=/; max-age=2592000; SameSite=Lax`
  } catch {
    // Ignore cookie errors in restricted environments
  }
}

function swapDarkClassInstant(isDark: boolean) {
  const root = document.documentElement
  root.classList.add('theme-switching')
  root.classList.toggle('dark', isDark)
  void root.offsetHeight
  requestAnimationFrame(() => root.classList.remove('theme-switching'))
}

export function DemoProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<DemoProfile>(DEFAULT_DEMO_PROFILE)
  const [themeMode, setThemeModeState] = useState<ThemeMode>(DEFAULT_THEME_MODE)
  const [theme, setTheme] = useState<'dark' | 'light'>('light')
  const [accent, setAccentState] = useState<AccentThemeId>(DEFAULT_ACCENT)
  const [motion, setMotionState] = useState<MotionScheme>(DEFAULT_MOTION)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthLoading, setHealthLoading] = useState(true)
  const [agentConfig, setAgentConfig] = useState<AgentConfig>(DEFAULT_AGENT_CONFIG)
  const [agentConfigSource, setAgentConfigSource] = useState<'live' | 'demo' | 'syncing'>('demo')
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastTimer = useRef<number | null>(null)
  const configSyncTimer = useRef<number | null>(null)

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'default') => {
    setToast({ message, tone })
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 2400)
  }, [])

  useEffect(() => {
    try {
      const savedProfile = localStorage.getItem(DEMO_PROFILE_STORAGE_KEY)
      if (savedProfile) {
        const resolved = getDemoProfileById(savedProfile)
        setProfile(resolved)
        writeProfileCookie(resolved.id)
      } else {
        writeProfileCookie(DEFAULT_DEMO_PROFILE.id)
      }
    } catch {
      // Ignore storage errors
    }

    try {
      const savedMode = localStorage.getItem(THEME_MODE_STORAGE_KEY)
      const legacyTheme = localStorage.getItem(THEME_STORAGE_KEY)
      const nextMode: ThemeMode = isThemeMode(savedMode)
        ? savedMode
        : legacyTheme === 'dark'
          ? 'dark'
          : 'light'
      setThemeModeState(nextMode)
      const isDark = resolveIsDark(nextMode)
      setTheme(isDark ? 'dark' : 'light')
      document.documentElement.classList.toggle('dark', isDark)
    } catch {
      document.documentElement.classList.remove('dark')
    }

    try {
      const savedAccent = localStorage.getItem(ACCENT_STORAGE_KEY)
      const nextAccent: AccentThemeId = isAccentTheme(savedAccent) ? savedAccent : DEFAULT_ACCENT
      setAccentState(nextAccent)
      applyAccentAttribute(nextAccent)
    } catch {
      applyAccentAttribute(DEFAULT_ACCENT)
    }

    try {
      const savedMotion = localStorage.getItem(MOTION_STORAGE_KEY)
      const nextMotion: MotionScheme = isMotionScheme(savedMotion) ? savedMotion : DEFAULT_MOTION
      setMotionState(nextMotion)
      applyMotionAttribute(nextMotion)
    } catch {
      applyMotionAttribute(DEFAULT_MOTION)
    }

    setAgentConfig(loadAgentConfig(DEFAULT_DEMO_PROFILE.tenantId))
  }, [])

  // Reload company-scoped agent tuning locally, then hydrate from live ops-agent Postgres.
  useEffect(() => {
    let active = true
    const localCfg = loadAgentConfig(profile.tenantId)
    setAgentConfig(localCfg)
    setAgentConfigSource('syncing')

    apiFetch(`/api/agents/config?tenant_id=${encodeURIComponent(profile.tenantId)}`, profile)
      .then(async (res) => {
        if (!active) return
        if (!res.ok) {
          setAgentConfigSource('demo')
          return
        }
        const data = await res.json().catch(() => null)
        if (!active || !data) {
          setAgentConfigSource('demo')
          return
        }
        if (data._source === 'live' && data.config && typeof data.config === 'object') {
          const hydrated = fromBackendAgentConfig(
            data.config as Record<string, unknown>,
            localCfg
          )
          setAgentConfig(hydrated)
          saveAgentConfig(hydrated, profile.tenantId)
          setAgentConfigSource('live')
        } else {
          setAgentConfigSource('demo')
        }
      })
      .catch(() => {
        if (active) setAgentConfigSource('demo')
      })

    return () => {
      active = false
    }
  }, [profile])

  const scheduleBackendConfigSync = useCallback(
    (nextConfig: AgentConfig) => {
      if (configSyncTimer.current) window.clearTimeout(configSyncTimer.current)
      setAgentConfigSource('syncing')
      const targetProfile = profile
      configSyncTimer.current = window.setTimeout(() => {
        apiFetch('/api/agents/config', targetProfile, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tenant_id: targetProfile.tenantId,
            config: toBackendAgentConfig(nextConfig),
          }),
        })
          .then(async (res) => {
            const data = await res.json().catch(() => null)
            setAgentConfigSource(res.ok && data?._source === 'live' ? 'live' : 'demo')
          })
          .catch(() => {
            setAgentConfigSource('demo')
          })
      }, 350)
    },
    [profile]
  )

  useEffect(() => {
    if (themeMode !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      const isDark = mq.matches
      setTheme(isDark ? 'dark' : 'light')
      swapDarkClassInstant(isDark)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [themeMode])

  const setProfileById = useCallback((id: DemoProfile['id']) => {
    const resolved = getDemoProfileById(id)
    setProfile(resolved)
    writeProfileCookie(resolved.id)
    try {
      localStorage.setItem(DEMO_PROFILE_STORAGE_KEY, resolved.id)
    } catch {
      // Ignore storage errors
    }
  }, [])

  const setThemeMode = useCallback((mode: ThemeMode) => {
    setThemeModeState(mode)
    const isDark = resolveIsDark(mode)
    setTheme(isDark ? 'dark' : 'light')
    swapDarkClassInstant(isDark)
    try {
      localStorage.setItem(THEME_MODE_STORAGE_KEY, mode)
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light')
    } catch {
      // Ignore storage errors
    }
  }, [])

  const toggleTheme = useCallback(() => {
    setThemeMode(theme === 'dark' ? 'light' : 'dark')
  }, [setThemeMode, theme])

  const setAccent = useCallback((nextAccent: AccentThemeId) => {
    setAccentState(nextAccent)
    const root = document.documentElement
    root.classList.add('theme-switching')
    applyAccentAttribute(nextAccent)
    void root.offsetHeight
    requestAnimationFrame(() => root.classList.remove('theme-switching'))
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, nextAccent)
    } catch {
      // Ignore storage errors
    }
  }, [])

  const setMotion = useCallback((nextMotion: MotionScheme) => {
    setMotionState(nextMotion)
    applyMotionAttribute(nextMotion)
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, nextMotion)
    } catch {
      // Ignore storage errors
    }
  }, [])

  const updateAgentConfig = useCallback(
    (patch: Partial<AgentConfig>) => {
      setAgentConfig((prev) => {
        const merged = normalizeAgentConfig({
          ...prev,
          ...patch,
          agents: patch.agents
            ? patch.agents
            : {
                intake_guard: {
                  ...prev.agents.intake_guard,
                  ...(typeof patch.injectionThreshold === 'number'
                    ? { injectionThreshold: patch.injectionThreshold }
                    : {}),
                  ...(typeof patch.verifyAadhaarChecksum === 'boolean'
                    ? { verifyAadhaarChecksum: patch.verifyAadhaarChecksum }
                    : {}),
                  ...(typeof patch.scanHinglishAndTypos === 'boolean'
                    ? { scanHinglishAndTypos: patch.scanHinglishAndTypos }
                    : {}),
                },
                payments: {
                  ...prev.agents.payments,
                  ...(patch.replyTone ? { replyTone: patch.replyTone } : {}),
                  ...(typeof patch.temperature === 'number' ? { temperature: patch.temperature } : {}),
                  ...(typeof patch.autoResolveLimitInr === 'number'
                    ? { autoResolveLimitInr: patch.autoResolveLimitInr }
                    : {}),
                },
                risk_fraud: {
                  ...prev.agents.risk_fraud,
                  ...(typeof patch.pauseBankChanges === 'boolean'
                    ? { pauseBankChanges: patch.pauseBankChanges }
                    : {}),
                  ...(typeof patch.pauseFraudFlags === 'boolean'
                    ? { pauseFraudFlags: patch.pauseFraudFlags }
                    : {}),
                },
                dpdp_compliance: prev.agents.dpdp_compliance,
                policy_gate: prev.agents.policy_gate,
              },
        })
        saveAgentConfig(merged, profile.tenantId)
        scheduleBackendConfigSync(merged)
        return merged
      })
    },
    [profile.tenantId, scheduleBackendConfigSync]
  )

  const updateSpecialistAgent = useCallback(
    (agentId: TunableAgentId, patch: Partial<SpecialistAgentConfig>) => {
      setAgentConfig((prev) => {
        const next = applySpecialistPatch(prev, agentId, patch)
        saveAgentConfig(next, profile.tenantId)
        scheduleBackendConfigSync(next)
        return next
      })
    },
    [profile.tenantId, scheduleBackendConfigSync]
  )

  const resetAgentConfig = useCallback(() => {
    if (configSyncTimer.current) window.clearTimeout(configSyncTimer.current)
    const fresh = normalizeAgentConfig(DEFAULT_AGENT_CONFIG)
    setAgentConfig(fresh)
    saveAgentConfig(fresh, profile.tenantId)
    setAgentConfigSource('syncing')
    apiFetch(`/api/agents/config?tenant_id=${encodeURIComponent(profile.tenantId)}`, profile, {
      method: 'DELETE',
    })
      .then(async (res) => {
        const data = await res.json().catch(() => null)
        if (res.ok && data?._source === 'live' && data.config) {
          const hydrated = fromBackendAgentConfig(
            data.config as Record<string, unknown>,
            DEFAULT_AGENT_CONFIG
          )
          setAgentConfig(hydrated)
          saveAgentConfig(hydrated, profile.tenantId)
          setAgentConfigSource('live')
        } else {
          setAgentConfigSource('demo')
        }
      })
      .catch(() => {
        setAgentConfigSource('demo')
      })
  }, [profile])

  const refreshHealth = useCallback(async () => {
    setHealthLoading(true)
    try {
      const res = await fetch('/api/health', { cache: 'no-store' })
      if (res.ok) {
        const data = (await res.json()) as HealthResponse
        setHealth(data)
      }
    } catch {
      setHealth({
        status: 'offline',
        mode: 'demo',
        gateway: { status: 'offline', redis: 'offline', provider: 'demo', url_configured: false },
        ops_agent: { status: 'offline', db: 'demo_snapshot', mcp: 'offline', url_configured: false },
        checked_at: new Date().toISOString(),
      })
    } finally {
      setHealthLoading(false)
    }
  }, [])

  useEffect(() => {
    refreshHealth()
  }, [refreshHealth])

  return (
    <DemoContext.Provider
      value={{
        profile,
        setProfileById,
        theme,
        themeMode,
        setThemeMode,
        toggleTheme,
        accent,
        setAccent,
        motion,
        setMotion,
        health,
        healthLoading,
        refreshHealth,
        agentConfig,
        agentConfigSource,
        updateAgentConfig,
        updateSpecialistAgent,
        resetAgentConfig,
        showToast,
      }}
    >
      {children}
      {toast && (
        <M3Snackbar
          message={toast.message}
          tone={toast.tone}
          onClose={() => setToast(null)}
        />
      )}
    </DemoContext.Provider>
  )
}

export function useDemo() {
  const ctx = useContext(DemoContext)
  if (!ctx) {
    throw new Error('useDemo must be used within DemoProvider')
  }
  return ctx
}
