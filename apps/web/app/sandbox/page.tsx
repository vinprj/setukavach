'use client'

import React, { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  Compass,
  Cpu,
  FileText,
  Loader2,
  ScanSearch,
  ScanText,
  Send,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { AgentLoadingCard } from '@/components/AgentLoadingCard'
import { useDemo } from '@/components/DemoContext'
import { DemoTour } from '@/components/DemoTour'
import { MarkdownView } from '@/components/MarkdownView'
import { M3Button, M3Chip, M3LinearProgress, M3Switch } from '@/components/m3/ExpressiveControls'
import { PageIntro } from '@/components/PageIntro'
import { RecentActivityPanel } from '@/components/RecentActivityPanel'
import { RedactionDiff } from '@/components/RedactionDiff'
import { SourceBanner, StatusBadge } from '@/components/StatusBadge'
import { TechnicalDetails } from '@/components/TechnicalDetails'
import { apiFetch } from '@/lib/client-api'
import { SANDBOX_SAMPLES } from '@/lib/demo-data'
import { getActiveConnectionPayload, type LlmConnection } from '@/lib/llm-connections'
import { SANDBOX_TOUR_STEPS, SANDBOX_TOUR_STORAGE_KEY } from '@/lib/tour-steps'
import type { DetectedEntity, InjectionResult } from '@/lib/types'

const SYNTHETIC_SAMPLE_FILES = [
  {
    id: 'sample-kyc-slip',
    label: 'Sample KYC slip (synthetic)',
    text: 'KYC SLIP [SYNTHETIC DEMO] // Name: Aarav Mehta | Aadhaar: 2341 2341 2346 | PAN: ABCDE1234F | Mobile: +91 98201 44512 | UPI: aarav.demo@okaxis',
  },
  {
    id: 'sample-refund-receipt',
    label: 'Sample refund receipt (synthetic)',
    text: 'RECEIPT #ORD-5002 [SYNTHETIC DEMO] // Customer: Priya Sharma, flat 402, Andheri West | Refund: Rs. 3,450 | Phone: 9876543210 | UPI: priya.demo@ybl',
  },
] as const

interface SandboxResult {
  mode: 'redact' | 'ocr'
  originalText: string
  redactedText: string
  entities: DetectedEntity[]
  injection: InjectionResult
  latencyMs: number
  provider?: string
  source?: string
}

export default function SandboxPage() {
  const { profile, agentConfig } = useDemo()
  const [inputText, setInputText] = useState<string>(SANDBOX_SAMPLES[0].text)
  const [activeSampleId, setActiveSampleId] = useState<string>(SANDBOX_SAMPLES[0].id)
  const [result, setResult] = useState<SandboxResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [chatLoading, setChatLoading] = useState(false)
  const [rehydrate, setRehydrate] = useState(agentConfig.rehydrateReplies)
  const [chatResponse, setChatResponse] = useState<{
    blocked: boolean
    text: string
    source?: string
  } | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [tourOpen, setTourOpen] = useState(false)
  const [activeConnection, setActiveConnection] = useState<LlmConnection | null>(null)
  const [activityTick, setActivityTick] = useState(0)
  const responseRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setActiveConnection(getActiveConnectionPayload(profile.tenantId)?.connection ?? null)
  }, [profile.tenantId])

  const scrollToResponse = () => {
    requestAnimationFrame(() => {
      responseRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  useEffect(() => {
    setRehydrate(agentConfig.rehydrateReplies)
  }, [agentConfig.rehydrateReplies])

  const runRedact = async (textToScan: string, mode: 'redact' | 'ocr' = 'redact') => {
    setLoading(true)
    setErrorMsg(null)
    setChatResponse(null)
    scrollToResponse()
    try {
      const res = await apiFetch('/api/sandbox/redact', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: textToScan, store_vault: false }),
      })
      const data = await res.json()
      if (!res.ok) {
        setErrorMsg(data?.error?.message ?? `Could not scan text (HTTP ${res.status}).`)
        return
      }
      setResult({
        mode,
        originalText: textToScan,
        redactedText: data.redacted_text,
        entities: data.entities ?? [],
        injection: data.injection,
        latencyMs: data.latency_ms ?? 0,
        source: data._source,
      })
    } catch {
      setErrorMsg('Could not reach the privacy filter. Check that the backend is running.')
    } finally {
      setLoading(false)
      setActivityTick((n) => n + 1)
    }
  }

  const handleSampleClick = (id: string, text: string, mode: 'redact' | 'ocr' = 'redact') => {
    setActiveSampleId(id)
    setInputText(text)
    runRedact(text, mode)
  }

  const handleSendToLlm = async () => {
    const textToSend = inputText
    if (!textToSend.trim()) return
    const active = getActiveConnectionPayload(profile.tenantId)
    if (active?.missingSessionKey) {
      setErrorMsg(
        `API key for "${active.connection.name}" is missing in this browser tab. Re-add it on API & Connections or switch back to Server default.`
      )
      return
    }

    setChatLoading(true)
    setLoading(true)
    setErrorMsg(null)
    setChatResponse(null)
    scrollToResponse()

    const redactTask = apiFetch('/api/sandbox/redact', profile, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: textToSend, store_vault: false }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => null)
        if (res.ok && data) {
          setResult({
            mode: 'redact',
            originalText: textToSend,
            redactedText: data.redacted_text,
            entities: data.entities ?? [],
            injection: data.injection,
            latencyMs: data.latency_ms ?? 0,
            source: data._source,
          })
          setActivityTick((n) => n + 1)
        }
      })
      .catch(() => {
        // Keep AI preview flow non-blocking if redact preview request fails
      })
      .finally(() => {
        setLoading(false)
      })

    const chatTask = (async () => {
      try {
        const res = await apiFetch('/api/sandbox/chat', profile, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: textToSend,
            rehydrate,
            ...(active ? { connection: active.payload } : {}),
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (res.status === 400 && data?.error?.type === 'prompt_injection_blocked') {
          const rules = Array.isArray(data.error.matched_rules)
            ? data.error.matched_rules.join(', ')
            : 'safety policy'
          setChatResponse({
            blocked: true,
            text: `The privacy filter stopped this message before sending it to the AI.\n\nDetected trigger: \`${rules}\``,
            source: data._source,
          })
          return
        }
        if (!res.ok) {
          setErrorMsg(data?.error?.message ?? `AI preview failed (HTTP ${res.status}).`)
          return
        }
        const content = data?.choices?.[0]?.message?.content ?? 'No reply returned.'
        setChatResponse({
          blocked: false,
          text: content,
          source: data._source,
        })
      } catch {
        setErrorMsg('Could not reach the AI preview endpoint.')
      } finally {
        setChatLoading(false)
        setActivityTick((n) => n + 1)
      }
    })()

    await Promise.all([redactTask, chatTask])
  }

  const riskPercent = Math.min(100, Math.round((result?.injection.risk_score ?? 0) * 100))

  return (
    <div className="space-y-6 animate-enter">
      {result?.source && <SourceBanner source={result.source} />}

      <PageIntro
        title="Privacy Sandbox"
        description="Paste a synthetic customer message or load a sample file to see which structured Indian IDs get replaced and whether an injection pattern is found before reaching an AI."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="start-sandbox-tour-btn"
              onClick={() => setTourOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-2 text-xs font-semibold text-[var(--accent-ink)] transition-opacity hover:opacity-90"
            >
              <Compass className="h-3.5 w-3.5" />
              Take tour
            </button>
            <Link
              href="/audit"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-low)]"
            >
              <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
              Activity Log
            </Link>
          </div>
        }
      />

      {/* M3 Expressive Filter Chips (no decorative dots) */}
      <div data-tour="sandbox-samples" className="space-y-2">
        <div className="text-xs font-medium text-[var(--text-secondary)]">
          Try an example
        </div>
        <div className="flex flex-wrap gap-2">
          {SANDBOX_SAMPLES.map((s) => (
            <M3Chip
              key={s.id}
              testId={`sample-${s.id}`}
              selected={activeSampleId === s.id}
              tone={
                s.badge === 'ATTACK'
                  ? 'danger'
                  : s.badge === 'SAFE'
                    ? 'success'
                    : s.badge === 'OCR'
                      ? 'info'
                      : 'default'
              }
              icon={
                s.badge === 'ATTACK' ? (
                  <ShieldAlert className="h-3.5 w-3.5" />
                ) : s.badge === 'SAFE' ? (
                  <ShieldCheck className="h-3.5 w-3.5" />
                ) : s.badge === 'OCR' ? (
                  <FileText className="h-3.5 w-3.5" />
                ) : (
                  <ScanSearch className="h-3.5 w-3.5" />
                )
              }
              label={s.label}
              onClick={() => handleSampleClick(s.id, s.text)}
            />
          ))}
        </div>
      </div>

      {/* Primary Input Card */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div data-tour="sandbox-input" className="space-y-2">
          <label htmlFor="sandbox-input" className="text-xs font-semibold text-[var(--text-primary)]">
            Customer message (English or Hinglish — synthetic data only)
          </label>
          <textarea
            id="sandbox-input"
            data-testid="sandbox-textarea"
            rows={4}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder="Paste a synthetic support message with an Aadhaar, PAN, UPI ID, phone number, or a suspicious instruction…"
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
          />
        </div>

        <div data-tour="sandbox-actions" className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <M3Button
              type="button"
              data-testid="run-redact-btn"
              onClick={() => runRedact(inputText)}
              disabled={loading || !inputText.trim()}
              variant="filled"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ScanText className="h-3.5 w-3.5" />
              )}
              {loading ? 'Checking…' : 'Check & hide private info'}
            </M3Button>

            {SYNTHETIC_SAMPLE_FILES.map((sample) => (
              <button
                key={sample.id}
                type="button"
                onClick={() => handleSampleClick(sample.id, sample.text, 'ocr')}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)] disabled:opacity-60"
              >
                <FileText className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                {sample.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/integrations"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-border)] hover:text-[var(--text-primary)]"
            >
              <Cpu className="h-3 w-3 text-[var(--accent)]" />
              {activeConnection
                ? `${activeConnection.name}${activeConnection.model ? ` · ${activeConnection.model}` : ''}`
                : 'Model: Server default'}
            </Link>

            <button
              type="button"
              onClick={handleSendToLlm}
              disabled={chatLoading || !inputText.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)] disabled:opacity-60"
            >
              {chatLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {chatLoading ? 'Generating reply…' : 'Preview AI reply'}
            </button>
          </div>
        </div>

        <p data-tour="sandbox-coverage" className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
          Public demo: real file uploads are disabled — use the synthetic sample files above instead of personal IDs or receipts.{' '}
          <strong className="font-medium text-[var(--text-primary)]">What we don&apos;t detect yet:</strong> free-form names (e.g. &ldquo;Priya Sharma&rdquo;), postal addresses (e.g. &ldquo;flat 402, Andheri West&rdquo;), and email addresses.
        </p>

        <div data-tour="sandbox-rehydrate" className="rounded-2xl bg-[var(--md-surface-container-low)] px-4">
          <M3Switch
            id="rehydrate-toggle"
            checked={rehydrate}
            onChange={setRehydrate}
            label="Restore detected values in your reply preview"
            description="Detected values are replaced before reaching the model, and restored only in your preview."
          />
        </div>

        <TechnicalDetails label="Technical details (endpoints, headers & threshold)">
          <div className="space-y-1 font-mono text-[11px]">
            <div>block_threshold: {agentConfig.injectionThreshold.toFixed(2)}</div>
            <div>redact_endpoint: POST /api/sandbox/redact</div>
            <div>ocr_endpoint: disabled on public demo (sample files only)</div>
            <div>chat_header: X-Rehydrate: {rehydrate ? 'true' : 'false'}</div>
          </div>
        </TechnicalDetails>
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Response anchor — auto-scrolled when user triggers scan or AI reply */}
      <div ref={responseRef} className="scroll-mt-20 space-y-5">
      {/* Graceful loading indicators */}
      {loading && (
        <AgentLoadingCard
          testId="sandbox-scan-loading"
          title="Checking message"
          subtitle="Scanning for structured Indian IDs and prompt-injection patterns…"
        />
      )}

      {chatLoading && (
        <AgentLoadingCard
          testId="sandbox-chat-loading"
          title="Generating AI reply"
          subtitle="Redacting detected values before sending the prompt to the model…"
        />
      )}

      {/* Results */}
      {result && !loading && (
        <div className="space-y-5 animate-panel-in">
          {/* Plain-English Injection Check Verdict */}
          <div
            className={`rounded-2xl border p-5 space-y-3 ${
              result.injection.blocked
                ? 'border-rose-200 bg-rose-50/70 dark:border-rose-500/30 dark:bg-rose-500/10'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {result.injection.blocked ? (
                  <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                ) : (
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                )}
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  {result.injection.blocked
                    ? 'Injection pattern detected — blocked before reaching the AI'
                    : 'No injection pattern found'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={result.source === 'live' ? 'teal' : 'amber'}>
                  {result.source === 'live' ? 'Live gateway' : 'Simulated (demo fallback)'}
                </StatusBadge>
                <StatusBadge tone={result.injection.blocked ? 'rose' : 'emerald'}>
                  {result.injection.blocked ? 'Blocked' : 'No injection pattern found'}
                </StatusBadge>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex-1">
                <M3LinearProgress
                  value={riskPercent}
                  max={100}
                  height="sm"
                  tone={
                    result.injection.blocked
                      ? 'rose'
                      : riskPercent >= 35
                        ? 'amber'
                        : 'emerald'
                  }
                  label="Prompt injection check score"
                />
              </div>
              <span className="text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                {riskPercent}% injection score
              </span>
            </div>

            <TechnicalDetails label="Technical details (risk score, threshold & rules)">
              <div className="space-y-1.5 font-mono text-[11px]">
                <div>risk_score: {result.injection.risk_score.toFixed(2)}</div>
                <div>block_threshold: {agentConfig.injectionThreshold.toFixed(2)}</div>
                <div>severity: {result.injection.severity}</div>
                <div>
                  source_mode: {result.mode}
                  {result.provider ? ` (${result.provider})` : ''}
                </div>
                {result.injection.matched_rules.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {result.injection.matched_rules.map((rule) => (
                      <span
                        key={rule}
                        className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200"
                      >
                        {rule}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </TechnicalDetails>
          </div>

          <RedactionDiff
            originalText={result.originalText}
            redactedText={result.redactedText}
            entities={result.entities}
            latencyMs={result.latencyMs}
          />
        </div>
      )}

      {/* Optional AI Reply Preview */}
      {chatResponse && !chatLoading && (
        <div
          className={`animate-panel-in rounded-2xl border p-5 space-y-2 ${
            chatResponse.blocked
              ? 'border-rose-200 bg-rose-50/70 dark:border-rose-500/30 dark:bg-rose-500/10'
              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {chatResponse.blocked ? 'Stopped before reaching the AI' : 'Sample AI reply'}
            </span>
            {chatResponse.source && (
              <StatusBadge tone={chatResponse.source === 'live' ? 'teal' : 'amber'}>
                {chatResponse.source === 'live' ? 'Live gateway' : 'Simulated (demo fallback)'}
              </StatusBadge>
            )}
          </div>
          <MarkdownView content={chatResponse.text} />
        </div>
      )}
      </div>

      {/* Inline Recent Activity Log */}
      <RecentActivityPanel refreshKey={activityTick} />

      <DemoTour
        steps={SANDBOX_TOUR_STEPS}
        storageKey={SANDBOX_TOUR_STORAGE_KEY}
        open={tourOpen}
        onOpenChange={setTourOpen}
        autoStart
      />
    </div>
  )
}
