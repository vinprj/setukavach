'use client'

import React, { useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Play,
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
  const [pingingRowId, setPingingRowId] = useState<string | null>(null)
  const [rowPingResult, setRowPingResult] = useState<
    Record<string, { ok: boolean; text: string; model?: string; latencyMs?: number }>
  >({})
  const [editingKeyRowId, setEditingKeyRowId] = useState<string | null>(null)
  const [editingKeyValue, setEditingKeyValue] = useState('')
  const [showEditKey, setShowEditKey] = useState(false)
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

  const openKeyEditor = (conn: LlmConnection) => {
    setEditingKeyRowId(conn.id)
    setEditingKeyValue('')
    setShowEditKey(false)
  }

  const closeKeyEditor = () => {
    setEditingKeyRowId(null)
    setEditingKeyValue('')
    setShowEditKey(false)
  }

  const handleSaveRowKey = (conn: LlmConnection, e?: React.FormEvent) => {
    e?.preventDefault()
    const preset = getPresetMeta(conn.preset)
    const trimmed = editingKeyValue.trim()
    if (!trimmed && preset.requiresApiKey) {
      showToast(`Enter your ${preset.label} API key`, 'error')
      return
    }
    saveSessionApiKey(conn.id, trimmed)
    const updated = connections.map((c) =>
      c.id === conn.id ? { ...c, hasApiKey: Boolean(trimmed) } : c
    )
    persistConnections(updated, activeId)
    setRowPingResult((prev) => {
      const copy = { ...prev }
      delete copy[conn.id]
      return copy
    })
    closeKeyEditor()
    showToast(
      trimmed
        ? `${conn.name}: API key updated for this tab`
        : `${conn.name}: API key cleared for this tab`,
      'success'
    )
  }

  const handleTestRow = async (conn: LlmConnection) => {
    const key = loadSessionApiKey(conn.id)
    const preset = getPresetMeta(conn.preset)
    if ((preset.requiresApiKey || conn.hasApiKey) && !key) {
      openKeyEditor(conn)
      showToast(`Enter your ${conn.name} API key for this tab first`, 'error')
      return
    }
    setTestingRowId(conn.id)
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
            model: c.model || res.models[0] || '',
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

  const handleModelChange = (conn: LlmConnection, nextModel: string) => {
    const updated = connections.map((c) =>
      c.id === conn.id ? { ...c, model: nextModel } : c
    )
    persistConnections(updated, activeId)
    setRowPingResult((prev) => {
      const copy = { ...prev }
      delete copy[conn.id]
      return copy
    })
    showToast(`${conn.name}: selected ${nextModel}`, 'default')
  }

  const handlePingModel = async (conn: LlmConnection) => {
    const targetModel = conn.model.trim()
    if (!targetModel) {
      showToast('Pick or discover a model first', 'error')
      return
    }
    const key = loadSessionApiKey(conn.id)
    const preset = getPresetMeta(conn.preset)
    if ((preset.requiresApiKey || conn.hasApiKey) && !key) {
      openKeyEditor(conn)
      showToast(`Enter your ${conn.name} API key for this tab first`, 'error')
      return
    }
    setPingingRowId(conn.id)
    const started = Date.now()
    try {
      const res = await apiFetch('/api/sandbox/chat', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            {
              role: 'user',
              content: 'Health ping: reply briefly with OK and your model name.',
            },
          ],
          system_prompt: 'Reply with a single short sentence confirming you are online.',
          temperature: 0,
          rehydrate: false,
          stream: false,
          connection: {
            provider: conn.provider,
            base_url: conn.baseUrl || undefined,
            model: targetModel,
            api_key: key || undefined,
          },
        }),
      })
      const data = await res.json().catch(() => ({}))
      const latencyMs =
        typeof data?.latency_ms === 'number' ? data.latency_ms : Date.now() - started
      if (!res.ok) {
        const msg = data?.error?.message ?? `Inference failed (HTTP ${res.status})`
        setRowPingResult((prev) => ({
          ...prev,
          [conn.id]: { ok: false, text: msg, latencyMs },
        }))
        showToast(`${targetModel}: ${msg}`, 'error')
        return
      }
      const returnedModel =
        typeof data?.model === 'string' && data.model.trim() ? data.model : targetModel
      const replyPreview = String(data?.choices?.[0]?.message?.content ?? '')
        .trim()
        .slice(0, 80)
      setRowPingResult((prev) => ({
        ...prev,
        [conn.id]: {
          ok: true,
          model: returnedModel,
          latencyMs,
          text: replyPreview || 'Model responded cleanly.',
        },
      }))
      showToast(`Active model verified: ${returnedModel}`, 'success')
    } catch {
      setRowPingResult((prev) => ({
        ...prev,
        [conn.id]: {
          ok: false,
          text: 'Could not reach inference endpoint via privacy gateway.',
        },
      }))
      showToast('Inference test failed', 'error')
    } finally {
      setPingingRowId(null)
    }
  }

  const handleRemove = (conn: LlmConnection) => {
    clearSessionApiKey(conn.id)
    if (editingKeyRowId === conn.id) {
      closeKeyEditor()
    }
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
            Connect Ollama, LM Studio, vLLM, or your own OpenRouter, NVIDIA NIM, or Sarvam API
            key. Requests still pass through SetuKavach PII redaction, vault encryption, and
            injection blocking.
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
              const needsKeyReentry = (preset.requiresApiKey || conn.hasApiKey) && !sessionKeyPresent
              const isEditingKey = editingKeyRowId === conn.id
              const modelOptions = Array.from(
                new Set(
                  [
                    ...(conn.model ? [conn.model] : []),
                    ...((conn.lastModels ?? []).filter((m) => !/embed/i.test(m))),
                  ].filter(Boolean)
                )
              )
              const ping = rowPingResult[conn.id]
              return (
                <div
                  key={conn.id}
                  className="space-y-3 px-6 py-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-4">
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
                        onClick={() => (isEditingKey ? closeKeyEditor() : openKeyEditor(conn))}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                          needsKeyReentry
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-200'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--md-surface-container-low)]'
                        }`}
                      >
                        <KeyRound className="h-3 w-3" />
                        {isEditingKey
                          ? 'Close key'
                          : needsKeyReentry
                            ? 'Re-enter key'
                            : 'Update key'}
                      </button>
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

                  {/* Inline API key editor (sessionStorage only) */}
                  {isEditingKey && (
                    <form
                      onSubmit={(e) => handleSaveRowKey(conn, e)}
                      className="space-y-2 rounded-2xl border border-[var(--accent-border)] bg-[var(--md-surface-container-low)] p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative flex min-w-[200px] flex-1 items-center">
                          <input
                            type={showEditKey ? 'text' : 'password'}
                            value={editingKeyValue}
                            onChange={(e) => setEditingKeyValue(e.target.value)}
                            placeholder={
                              preset.requiresApiKey
                                ? `Paste ${preset.label} API key`
                                : 'Paste API key (leave blank to clear)'
                            }
                            autoComplete="off"
                            autoFocus
                            aria-label={`API key for ${conn.name}`}
                            className="w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 pl-3.5 pr-9 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowEditKey((v) => !v)}
                            className="absolute right-2 rounded-full p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            aria-label={showEditKey ? 'Hide API key' : 'Show API key'}
                          >
                            {showEditKey ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <M3Button type="submit" size="sm">
                          Save key
                        </M3Button>
                        <button
                          type="button"
                          onClick={closeKeyEditor}
                          className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-high)]"
                        >
                          Cancel
                        </button>
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        Saved only in this tab&apos;s <code className="font-mono">sessionStorage</code>
                        {' '}— never written to <code className="font-mono">localStorage</code> or
                        audit logs.
                      </p>
                    </form>
                  )}

                  {/* Active Model Selector & Inference Ping */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
                    {modelOptions.length > 0 ? (
                      <label className="flex min-w-0 flex-1 items-center gap-2 sm:max-w-md">
                        <span className="shrink-0 text-[11px] font-medium text-[var(--text-secondary)]">
                          Active model
                        </span>
                        <select
                          value={conn.model || modelOptions[0]}
                          onChange={(e) => handleModelChange(conn, e.target.value)}
                          aria-label={`Active model for ${conn.name}`}
                          className="min-w-0 flex-1 rounded-full border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-3 py-1.5 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                          {modelOptions.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        Click <strong>Test</strong> to load available models.
                      </span>
                    )}

                    <button
                      type="button"
                      disabled={pingingRowId === conn.id || modelOptions.length === 0 || needsKeyReentry}
                      onClick={() => handlePingModel(conn)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)]/70 px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-soft)] disabled:opacity-45"
                    >
                      {pingingRowId === conn.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Play className="h-3 w-3" />
                      )}
                      {pingingRowId === conn.id ? 'Pinging…' : 'Test active model'}
                    </button>
                  </div>

                  {ping && (
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] ${
                        ping.ok
                          ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]/45 text-[var(--accent-ink)]'
                          : 'border-rose-500/30 bg-[var(--md-error-container)] text-rose-900 dark:text-rose-200'
                      }`}
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        {ping.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="truncate">
                          {ping.ok && ping.model ? (
                            <>
                              <strong>{ping.model}</strong>: {ping.text}
                            </>
                          ) : (
                            ping.text
                          )}
                        </span>
                      </span>
                      {typeof ping.latencyMs === 'number' && ping.latencyMs > 0 && (
                        <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-80">
                          {(ping.latencyMs / 1000).toFixed(2)} s
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
