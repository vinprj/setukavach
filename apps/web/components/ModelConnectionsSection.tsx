'use client'

import React, { useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { useDemo } from '@/components/DemoContext'
import { M3Button, M3Chip, M3SegmentedGroup } from '@/components/m3/ExpressiveControls'
import { StatusBadge } from '@/components/StatusBadge'
import { apiFetch } from '@/lib/client-api'
import {
  LLM_PRESETS,
  clearSessionApiKey,
  getPresetMeta,
  loadActiveConnectionId,
  loadLlmConnections,
  loadSessionApiKey,
  saveActiveConnectionId,
  saveLlmConnections,
  saveSessionApiKey,
  type LlmConnection,
  type LlmPresetId,
} from '@/lib/llm-connections'

interface TestResultState {
  ok: boolean
  message: string
  models: string[]
  latencyMs: number
}

export function ModelConnectionsSection({
  onActiveChange,
}: {
  onActiveChange?: (conn: LlmConnection | null) => void
}) {
  const { profile, showToast } = useDemo()
  const [connections, setConnections] = useState<LlmConnection[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)

  // Form state
  const [presetId, setPresetId] = useState<LlmPresetId>('ollama')
  const [name, setName] = useState('Local Ollama')
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:11434/v1')
  const [model, setModel] = useState('qwen2.5:7b')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testingRowId, setTestingRowId] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<TestResultState | null>(null)

  useEffect(() => {
    const loaded = loadLlmConnections()
    setConnections(loaded)
    const active = loadActiveConnectionId(profile.tenantId)
    setActiveId(active)
    const found = loaded.find((c) => c.id === active && c.tenantId === profile.tenantId) ?? null
    onActiveChange?.(found)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.tenantId])

  const tenantConnections = useMemo(
    () => connections.filter((c) => c.tenantId === profile.tenantId),
    [connections, profile.tenantId]
  )

  const activePreset = getPresetMeta(presetId)

  const handlePresetChange = (next: LlmPresetId) => {
    const meta = getPresetMeta(next)
    setPresetId(next)
    setName(
      meta.id === 'ollama'
        ? 'Local Ollama'
        : meta.id === 'lmstudio'
          ? 'Local LM Studio'
          : meta.id === 'vllm'
            ? 'Self-hosted vLLM'
            : meta.label
    )
    setBaseUrl(meta.defaultBaseUrl)
    setModel(meta.defaultModel)
    setTestResult(null)
  }

  const persistConnections = (next: LlmConnection[], nextActiveId = activeId) => {
    setConnections(next)
    saveLlmConnections(next)
    setActiveId(nextActiveId)
    saveActiveConnectionId(profile.tenantId, nextActiveId)
    const found = next.find((c) => c.id === nextActiveId && c.tenantId === profile.tenantId) ?? null
    onActiveChange?.(found)
  }

  const runProbe = async (payload: {
    provider: LlmConnection['provider']
    base_url: string
    api_key?: string
    model?: string
  }): Promise<TestResultState> => {
    try {
      const res = await apiFetch('/api/providers/test', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      return {
        ok: Boolean(res.ok && data.ok),
        message:
          typeof data.message === 'string'
            ? data.message
            : res.ok
              ? 'Connection succeeded.'
              : `Connection failed (HTTP ${res.status}).`,
        models: Array.isArray(data.models) ? data.models : [],
        latencyMs: typeof data.latency_ms === 'number' ? data.latency_ms : 0,
      }
    } catch {
      return {
        ok: false,
        message: 'Could not reach /api/providers/test. Check that the web server is running.',
        models: [],
        latencyMs: 0,
      }
    }
  }

  const handleTestForm = async () => {
    setTesting(true)
    setTestResult(null)
    const res = await runProbe({
      provider: activePreset.provider,
      base_url: baseUrl.trim(),
      api_key: apiKey.trim() || undefined,
      model: model.trim() || undefined,
    })
    setTestResult(res)
    if (res.ok && !model.trim() && res.models.length > 0) {
      setModel(res.models[0])
    }
    setTesting(false)
  }

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault()
    const cleanName = name.trim() || activePreset.label
    const cleanBase = baseUrl.trim().replace(/\/+$/, '')
    if (!cleanBase) {
      showToast('Enter a Base URL first', 'error')
      return
    }
    if (activePreset.requiresApiKey && !apiKey.trim()) {
      showToast(`Enter your ${activePreset.label} API key`, 'error')
      return
    }
    const id = `conn_${Date.now()}`
    const trimmedKey = apiKey.trim()
    if (trimmedKey) {
      saveSessionApiKey(id, trimmedKey)
    }
    const record: LlmConnection = {
      id,
      tenantId: profile.tenantId,
      name: cleanName,
      preset: presetId,
      provider: activePreset.provider,
      baseUrl: cleanBase,
      model: model.trim(),
      hasApiKey: Boolean(trimmedKey),
      lastTestedAt: testResult ? new Date().toISOString() : undefined,
      lastTestOk: testResult?.ok,
      lastModels: testResult?.models,
      createdAt: new Date().toISOString().slice(0, 10),
    }
    persistConnections([record, ...connections], id)
    setApiKey('')
    setTestResult(null)
    setFormOpen(false)
    showToast(`${cleanName} set as active model`, 'success')
  }

  const handleSetActive = (id: string | null) => {
    saveActiveConnectionId(profile.tenantId, id)
    setActiveId(id)
    const found = connections.find((c) => c.id === id && c.tenantId === profile.tenantId) ?? null
    onActiveChange?.(found)
    showToast(found ? `Using ${found.name}` : 'Using server default model', 'default')
  }

  const handleTestRow = async (conn: LlmConnection) => {
    setTestingRowId(conn.id)
    const key = loadSessionApiKey(conn.id)
    const res = await runProbe({
      provider: conn.provider,
      base_url: conn.baseUrl,
      api_key: key || undefined,
      model: conn.model || undefined,
    })
    const updated = connections.map((c) =>
      c.id === conn.id
        ? {
            ...c,
            lastTestedAt: new Date().toISOString(),
            lastTestOk: res.ok,
            lastModels: res.models.length > 0 ? res.models : c.lastModels,
          }
        : c
    )
    persistConnections(updated, activeId)
    setTestingRowId(null)
    showToast(`${conn.name}: ${res.message}`, res.ok ? 'success' : 'error')
  }

  const handleRemove = (conn: LlmConnection) => {
    clearSessionApiKey(conn.id)
    const remaining = connections.filter((c) => c.id !== conn.id)
    const nextActive = activeId === conn.id ? null : activeId
    persistConnections(remaining, nextActive)
    showToast(`Removed ${conn.name}`, 'default')
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              Model Connections (Local &amp; BYOK)
            </h2>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">
            Connect Ollama, LM Studio, vLLM, or your own OpenRouter/Sarvam API key. Requests still
            pass through SetuKavach PII redaction, vault encryption, and injection blocking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeId && (
            <button
              type="button"
              onClick={() => handleSetActive(null)}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-low)]"
            >
              Use server default
            </button>
          )}
          <M3Button
            type="button"
            size="sm"
            onClick={() => {
              setFormOpen((v) => !v)
              setTestResult(null)
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add model connection
          </M3Button>
        </div>
      </div>

      {formOpen && (
        <form
          onSubmit={handleSave}
          className="space-y-4 rounded-3xl border border-[var(--accent-border)] bg-[var(--md-surface-container-low)] p-6"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              New local or BYOK connection
            </h3>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--md-surface-container-high)]"
              aria-label="Close connection form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--text-secondary)]">Provider preset</div>
            <div className="overflow-x-auto pb-1">
              <M3SegmentedGroup<LlmPresetId>
                ariaLabel="Model provider preset"
                value={presetId}
                onChange={handlePresetChange}
                options={LLM_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
              />
            </div>
            <p className="text-xs text-[var(--text-secondary)]">{activePreset.note}</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[var(--text-primary)]">Label</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My local Ollama"
                className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[var(--text-primary)]">
                Base URL (OpenAI-compatible)
              </span>
              <input
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:11434/v1"
                className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[var(--text-primary)]">Model name</span>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={activePreset.modelPlaceholder}
                className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text-primary)]">
                  API key {activePreset.requiresApiKey ? '(required)' : '(optional)'}
                </span>
                <StatusBadge tone="zinc">Tab session only</StatusBadge>
              </div>
              <div className="relative flex items-center">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={activePreset.requiresApiKey ? 'Paste provider API key' : 'Leave blank for local servers'}
                  autoComplete="off"
                  className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2.5 pl-4 pr-10 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2.5 rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  aria-label={showKey ? 'Hide API key' : 'Show API key'}
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            Keys are kept only in this tab&apos;s <code className="font-mono">sessionStorage</code>,
            never saved in <code className="font-mono">localStorage</code>, and never written to
            audit logs. Connections are reached from <code className="font-mono">dpdp-gateway</code>
            {' '}(gated by <code className="font-mono">ALLOW_CUSTOM_LLM_ENDPOINTS</code> on the
            server).
          </p>

          {testResult && (
            <div
              className={`space-y-2 rounded-2xl border p-4 text-xs ${
                testResult.ok
                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-rose-500/30 bg-[var(--md-error-container)] text-rose-800 dark:text-rose-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  {testResult.ok ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  {testResult.message}
                </span>
                {testResult.latencyMs > 0 && (
                  <span className="font-mono text-[11px] opacity-80">{testResult.latencyMs} ms</span>
                )}
              </div>
              {testResult.models.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] opacity-80">Click to use:</span>
                  {testResult.models.slice(0, 12).map((m) => (
                    <M3Chip
                      key={m}
                      label={m}
                      selected={model === m}
                      onClick={() => setModel(m)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <M3Button
              type="button"
              variant="outlined"
              size="sm"
              disabled={testing || !baseUrl.trim()}
              onClick={handleTestForm}
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {testing ? 'Testing…' : 'Test connection'}
            </M3Button>
            <M3Button type="submit" size="sm">
              Save &amp; activate
            </M3Button>
          </div>
        </form>
      )}

      {/* Saved Connections */}
      <div className="overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-6 py-4">
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            Saved connections ({tenantConnections.length})
          </div>
          <span className="text-xs text-[var(--text-secondary)]">
            {activeId && tenantConnections.some((c) => c.id === activeId)
              ? `Active in Sandbox: ${tenantConnections.find((c) => c.id === activeId)?.name}`
              : 'Active in Sandbox: Server default'}
          </span>
        </div>

        {tenantConnections.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs text-[var(--text-secondary)]">
            No custom model connections yet. Click <span className="font-semibold text-[var(--text-primary)]">Add model connection</span> to link Ollama, LM Studio, vLLM, or a BYOK cloud key.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {tenantConnections.map((conn) => {
              const isActive = conn.id === activeId
              const sessionKeyPresent = Boolean(loadSessionApiKey(conn.id))
              const preset = getPresetMeta(conn.preset)
              const needsKeyReentry = preset.requiresApiKey && !sessionKeyPresent
              return (
                <div
                  key={conn.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-6 py-4"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {conn.name}
                      </span>
                      <StatusBadge tone="zinc">{preset.label}</StatusBadge>
                      {isActive && <StatusBadge tone="emerald">Active</StatusBadge>}
                      {conn.lastTestOk === true && (
                        <StatusBadge tone="teal">Verified</StatusBadge>
                      )}
                      {conn.lastTestOk === false && (
                        <StatusBadge tone="rose">Unreachable</StatusBadge>
                      )}
                      {needsKeyReentry && (
                        <StatusBadge tone="amber">Key cleared (new tab)</StatusBadge>
                      )}
                    </div>
                    <div className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                      {conn.baseUrl}
                      {conn.model ? ` · ${conn.model}` : ' · (no model set)'}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={testingRowId === conn.id}
                      onClick={() => handleTestRow(conn)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-low)] disabled:opacity-50"
                    >
                      {testingRowId === conn.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      Test
                    </button>
                    {!isActive && (
                      <button
                        type="button"
                        onClick={() => handleSetActive(conn.id)}
                        className="rounded-full bg-[var(--accent-soft)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-ink)] transition-colors hover:brightness-95 dark:hover:brightness-110"
                      >
                        Use
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRemove(conn)}
                      className="rounded-full p-1.5 text-rose-700 transition-colors hover:bg-[var(--md-error-container)] dark:text-rose-300"
                      aria-label={`Remove ${conn.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
