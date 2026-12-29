'use client'

import React, { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  BookOpen,
  Building2,
  Check,
  Copy,
  Eye,
  FlaskConical,
  Inbox,
  KeyRound,
  Lock,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  User,
  UserCheck,
  Zap,
} from 'lucide-react'
import { useDemo } from '@/components/DemoContext'
import {
  M3Chip,
  M3SegmentedGroup,
  M3Slider,
  M3Switch,
} from '@/components/m3/ExpressiveControls'
import { PageIntro } from '@/components/PageIntro'
import { StatusBadge } from '@/components/StatusBadge'
import { TechnicalDetails } from '@/components/TechnicalDetails'
import {
  AGENT_PRESETS,
  describeStrictness,
  PROVIDER_MODELS,
  TUNABLE_AGENTS,
  type ProviderChoice,
  type ReplyTone,
  type TunableAgentId,
  type VaultTtlOption,
} from '@/lib/agent-config'
import { DEMO_COMPANIES } from '@/lib/tenants'

const LIMIT_PRESETS = [500, 2000, 5000, 10000]
const AUTO_RESOLVE_PRESETS = [0, 250, 500, 1000, 1500]
const TTL_OPTIONS: Array<{ value: VaultTtlOption; label: string }> = [
  { value: 60, label: '1 min' },
  { value: 300, label: '5 min' },
  { value: 600, label: '10 min' },
  { value: 1800, label: '30 min' },
]

function isValidAgentId(value: string | null): value is TunableAgentId {
  return TUNABLE_AGENTS.some((a) => a.id === value)
}

function getAgentIcon(id: TunableAgentId) {
  switch (id) {
    case 'intake_guard':
      return ShieldCheck
    case 'payments':
      return Zap
    case 'risk_fraud':
      return ShieldAlert
    case 'dpdp_compliance':
      return Sparkles
    case 'policy_gate':
      return Scale
  }
}

function TuneAgentsContent() {
  const searchParams = useSearchParams()
  const {
    profile,
    setProfileById,
    agentConfig,
    agentConfigSource,
    updateAgentConfig,
    updateSpecialistAgent,
    resetAgentConfig,
  } = useDemo()
  const [selectedAgent, setSelectedAgent] = useState<TunableAgentId>('payments')
  const [savedNotice, setSavedNotice] = useState(false)
  const [copiedEnv, setCopiedEnv] = useState(false)
  const [copiedJson, setCopiedJson] = useState(false)

  useEffect(() => {
    const param = searchParams.get('agent')
    if (isValidAgentId(param)) {
      setSelectedAgent(param)
    }
  }, [searchParams])

  const flashSaved = () => {
    setSavedNotice(true)
    window.setTimeout(() => setSavedNotice(false), 1600)
  }

  const patchGlobal = (partial: Parameters<typeof updateAgentConfig>[0]) => {
    updateAgentConfig(partial)
    flashSaved()
  }

  const patchAgent = (
    agentId: TunableAgentId,
    partial: Parameters<typeof updateSpecialistAgent>[1]
  ) => {
    updateSpecialistAgent(agentId, partial)
    flashSaved()
  }

  const activeMeta =
    TUNABLE_AGENTS.find((a) => a.id === selectedAgent) ?? TUNABLE_AGENTS[0]
  const activeAgentCfg = agentConfig.agents[selectedAgent]
  const strictness = describeStrictness(agentConfig.injectionThreshold)
  const providerMeta = PROVIDER_MODELS[agentConfig.provider]

  const highRefundPauses = 3450 > agentConfig.refundApprovalLimitInr
  const smallRefundPauses = 890 > agentConfig.refundApprovalLimitInr
  const smallRefundAuto = 400 <= agentConfig.autoResolveLimitInr
  const borderlineAttackBlocked = 0.62 >= agentConfig.injectionThreshold

  const activePresetId = AGENT_PRESETS.find(
    (preset) =>
      preset.config.refundApprovalLimitInr === agentConfig.refundApprovalLimitInr &&
      preset.config.injectionThreshold === agentConfig.injectionThreshold &&
      preset.config.replyTone === agentConfig.replyTone &&
      preset.config.vaultTtlSeconds === agentConfig.vaultTtlSeconds &&
      preset.config.rehydrateReplies === agentConfig.rehydrateReplies
  )?.id

  const envSnippet = [
    `TENANT_ID=${profile.tenantId}`,
    `LLM_PROVIDER=${agentConfig.provider}`,
    `OPS_AGENT_MODEL=${providerMeta.model}`,
    `INJECTION_BLOCK_THRESHOLD=${agentConfig.injectionThreshold.toFixed(2)}`,
    `VAULT_TTL_SECONDS=${agentConfig.vaultTtlSeconds}`,
    `AUTO_REFUND_LIMIT_INR=${agentConfig.autoResolveLimitInr}`,
    `REFUND_HIGH_RISK_THRESHOLD_INR=${agentConfig.refundApprovalLimitInr}`,
  ].join('\n')

  const copyText = async (text: string, which: 'env' | 'json') => {
    try {
      await navigator.clipboard.writeText(text)
      if (which === 'env') {
        setCopiedEnv(true)
        window.setTimeout(() => setCopiedEnv(false), 1600)
      } else {
        setCopiedJson(true)
        window.setTimeout(() => setCopiedJson(false), 1600)
      }
    } catch {
      // Ignore clipboard failures
    }
  }

  return (
    <div className="space-y-6 animate-enter">
      <PageIntro
        title="Tune Agents"
        description={`Configure each specialist agent separately for ${profile.tenantName}. Support Ops and Manager roles stay scoped under each company, and changes sync live to ops-agent Postgres for runtime enforcement.`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                agentConfigSource === 'live'
                  ? 'emerald'
                  : agentConfigSource === 'syncing'
                    ? 'teal'
                    : 'amber'
              }
            >
              {agentConfigSource === 'live'
                ? 'Live · Postgres'
                : agentConfigSource === 'syncing'
                  ? 'Syncing…'
                  : 'Local demo'}
            </StatusBadge>
            {savedNotice && (
              <StatusBadge tone="emerald" icon={<Check className="h-3.5 w-3.5" />}>
                Saved for {profile.tenantName}
              </StatusBadge>
            )}
            <Link
              href="/ops"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--md-surface-container-low)]"
            >
              <Inbox className="h-3.5 w-3.5" />
              Kavach Command
            </Link>
            <button
              type="button"
              data-testid="reset-agent-config-btn"
              onClick={() => {
                resetAgentConfig()
                flashSaved()
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-low)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset defaults
            </button>
          </div>
        }
      />

      {/* Company -> Roles Hierarchy Bar */}
      <section
        aria-label="Company and role scope"
        className="grid gap-3 md:grid-cols-2"
      >
        {DEMO_COMPANIES.map((company) => {
          const isCurrentCompany = company.tenantId === profile.tenantId
          return (
            <div
              key={company.tenantId}
              className={`rounded-2xl border p-4 transition-colors ${
                isCurrentCompany
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2
                    className={`h-4 w-4 ${
                      company.isIsolationTenant
                        ? 'text-indigo-600 dark:text-indigo-400'
                        : 'text-[var(--accent)]'
                    }`}
                  />
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    {company.tenantName}
                  </span>
                  {company.isIsolationTenant && (
                    <StatusBadge tone="zinc">Isolated org</StatusBadge>
                  )}
                </div>
                {isCurrentCompany && (
                  <StatusBadge tone="emerald">Active tuning scope</StatusBadge>
                )}
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                {company.profiles.map((roleProfile) => {
                  const activeRole = roleProfile.id === profile.id
                  const isManager = roleProfile.role === 'approver'
                  return (
                    <button
                      key={roleProfile.id}
                      type="button"
                      onClick={() => setProfileById(roleProfile.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                        activeRole
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-on)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--md-surface-container-low)]'
                      }`}
                    >
                      {isManager ? (
                        <UserCheck className="h-3.5 w-3.5" />
                      ) : (
                        <User className="h-3.5 w-3.5" />
                      )}
                      {isManager ? 'Manager agent' : 'Support Ops agent'}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </section>

      {/* Quick Company Presets */}
      {profile.role !== 'approver' && (
        <div
          role="status"
          data-testid="agents-readonly-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
        >
          <span>
            Read-only view: only a <strong>Manager (approver)</strong> can save or reset{' '}
            {profile.tenantName}&apos;s agent guardrails.
          </span>
        </div>
      )}

      <section aria-labelledby="presets-heading" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3.5">
        <div className="space-y-0.5">
          <h2 id="presets-heading" className="text-xs font-semibold text-[var(--text-primary)]">
            Quick preset for {profile.tenantName}
          </h2>
          <p className="text-[11px] text-[var(--text-secondary)]">
            {AGENT_PRESETS.find((p) => p.id === activePresetId)?.description ??
              'Custom per-agent tuning active.'}
          </p>
        </div>
        <M3SegmentedGroup
          ariaLabel="Agent configuration presets"
          value={activePresetId ?? 'custom'}
          onChange={(presetId) => {
            const found = AGENT_PRESETS.find((p) => p.id === presetId)
            if (found) patchGlobal(found.config)
          }}
          options={AGENT_PRESETS.map((p) => ({
            value: p.id,
            label: p.label,
          }))}
        />
      </section>

      {/* Per-Agent Tabs */}
      <div className="flex flex-wrap gap-2">
        {TUNABLE_AGENTS.map((agent) => {
          const Icon = getAgentIcon(agent.id)
          const active = agent.id === selectedAgent
          const cfg = agentConfig.agents[agent.id]
          return (
            <button
              key={agent.id}
              type="button"
              data-testid={`agent-tab-${agent.id}`}
              onClick={() => setSelectedAgent(agent.id)}
              className={`inline-flex items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs font-semibold transition-all ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--md-surface-container-low)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{agent.shortLabel}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                  cfg.enabled
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-zinc-500/15 text-[var(--text-secondary)]'
                }`}
              >
                {cfg.enabled ? 'On' : 'Paused'}
              </span>
            </button>
          )
        })}
      </div>

      {/* Main Two-Column Studio */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Left: Selected Agent Dedicated Tuning Card */}
        <div className="space-y-5 xl:col-span-7">
          <section className="space-y-5 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-[var(--text-primary)]">
                    {activeMeta.label}
                  </h2>
                  <StatusBadge tone={activeMeta.group === 'manager' ? 'amber' : activeMeta.group === 'guard' ? 'teal' : 'zinc'}>
                    {activeMeta.groupLabel}
                  </StatusBadge>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">{activeMeta.description}</p>
              </div>
              <M3Switch
                id={`toggle-${selectedAgent}`}
                checked={activeAgentCfg.enabled}
                onChange={(enabled) => patchAgent(selectedAgent, { enabled })}
                label={activeAgentCfg.enabled ? 'Active' : 'Paused'}
                description=""
              />
            </div>

            {/* Agent-Specific Controls */}
            {selectedAgent === 'intake_guard' && (
              <div className="space-y-5 border-t border-[var(--border-subtle)] pt-5">
                <M3Slider
                  id="injection-threshold"
                  label="Prompt-trick block threshold"
                  valueLabel={`${agentConfig.injectionThreshold.toFixed(2)} · ${strictness.label}`}
                  description={strictness.detail}
                  min={0.3}
                  max={0.9}
                  step={0.05}
                  value={agentConfig.injectionThreshold}
                  onChange={(injectionThreshold) =>
                    patchAgent('intake_guard', { injectionThreshold })
                  }
                  minLabel="0.30 (Strictest)"
                  maxLabel="0.90 (Most lenient)"
                />
                <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] px-4">
                  <M3Switch
                    id="switch-verhoeff"
                    checked={agentConfig.verifyAadhaarChecksum}
                    onChange={(verifyAadhaarChecksum) =>
                      patchAgent('intake_guard', { verifyAadhaarChecksum })
                    }
                    label="Verify Aadhaar checksum"
                    description="Avoids masking normal 12-digit order or tracking IDs by mistake."
                  />
                  <M3Switch
                    id="switch-hinglish"
                    checked={agentConfig.scanHinglishAndTypos}
                    onChange={(scanHinglishAndTypos) =>
                      patchAgent('intake_guard', { scanHinglishAndTypos })
                    }
                    label="Scan Hinglish and typo variations"
                    description="Detects private details written in mixed Hindi-English or Hindi digits."
                  />
                  <M3Switch
                    id="switch-rehydrate"
                    checked={agentConfig.rehydrateReplies}
                    onChange={(rehydrateReplies) => patchGlobal({ rehydrateReplies })}
                    label="Restore real values in your replies"
                    description="Default for Privacy Sandbox and Chat. The AI never sees raw numbers."
                  />
                </div>
              </div>
            )}

            {selectedAgent === 'payments' && (
              <div className="space-y-5 border-t border-[var(--border-subtle)] pt-5">
                <div className="space-y-3">
                  <M3Slider
                    id="auto-resolve-limit"
                    label="Auto-resolve low-risk refunds up to"
                    valueLabel={`₹${agentConfig.autoResolveLimitInr.toLocaleString('en-IN')}`}
                    description="Verified KYC orders at or below this amount resolve automatically without pausing."
                    min={0}
                    max={2000}
                    step={100}
                    value={agentConfig.autoResolveLimitInr}
                    onChange={(autoResolveLimitInr) =>
                      patchAgent('payments', { autoResolveLimitInr })
                    }
                    minLabel="₹0 (review every refund)"
                    maxLabel="₹2,000"
                  />
                  <div className="flex flex-wrap gap-2">
                    {AUTO_RESOLVE_PRESETS.map((amount) => (
                      <M3Chip
                        key={amount}
                        label={`₹${amount.toLocaleString('en-IN')}`}
                        selected={agentConfig.autoResolveLimitInr === amount}
                        onClick={() =>
                          patchAgent('payments', { autoResolveLimitInr: amount })
                        }
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}

            {selectedAgent === 'risk_fraud' && (
              <div className="space-y-2.5">
                <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] px-4">
                  <M3Switch
                    id="switch-upi-pause"
                    checked={true}
                    onChange={() => {}}
                    label="Always pause payout UPI changes"
                    description="Mandatory server-side lock — every bank or UPI change requires Manager sign-off."
                  />
                  <M3Switch
                    id="switch-fraud-pause"
                    checked={true}
                    onChange={() => {}}
                    label="Always pause fraud flags"
                    description="Mandatory server-side lock — automated account freezes wait for Manager review."
                  />
                </div>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  These two high-risk safety locks cannot be turned off from the UI to guarantee
                  payout and fraud security.
                </p>
              </div>
            )}

            {selectedAgent === 'dpdp_compliance' && (
              <div className="rounded-2xl border border-[var(--border-subtle)] px-4">
                <M3Switch
                  id="switch-retention-hold"
                  checked={activeAgentCfg.enforceRetentionHold ?? true}
                  onChange={(enforceRetentionHold) =>
                    patchAgent('dpdp_compliance', { enforceRetentionHold })
                  }
                  label="Enforce statutory retention holds"
                  description="Opens a review ticket instead of promising instant deletion when GST, tax, or invoice rules apply."
                />
              </div>
            )}

            {selectedAgent === 'policy_gate' && (
              <div className="space-y-5 border-t border-[var(--border-subtle)] pt-5">
                <div className="space-y-3">
                  <M3Slider
                    id="refund-limit"
                    label="Pause refunds above (Manager sign-off)"
                    valueLabel={`₹${agentConfig.refundApprovalLimitInr.toLocaleString('en-IN')}`}
                    description="Any refund larger than this threshold pauses in Needs Sign-off until a Manager approves."
                    min={0}
                    max={10000}
                    step={250}
                    value={agentConfig.refundApprovalLimitInr}
                    onChange={(refundApprovalLimitInr) =>
                      patchGlobal({ refundApprovalLimitInr })
                    }
                    minLabel="₹0 (review every refund)"
                    maxLabel="₹10,000"
                  />
                  <div className="flex flex-wrap gap-2">
                    {LIMIT_PRESETS.map((amount) => (
                      <M3Chip
                        key={amount}
                        label={`₹${amount.toLocaleString('en-IN')}`}
                        selected={agentConfig.refundApprovalLimitInr === amount}
                        onClick={() => patchGlobal({ refundApprovalLimitInr: amount })}
                      />
                    ))}
                  </div>
                </div>

                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                  <div className="text-sm font-medium text-[var(--text-primary)]">
                    Temporary vault lifetime
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    How long encrypted token mappings live before automatic deletion.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {TTL_OPTIONS.map((opt) => (
                      <M3Chip
                        key={opt.value}
                        label={opt.label}
                        selected={agentConfig.vaultTtlSeconds === opt.value}
                        onClick={() => patchGlobal({ vaultTtlSeconds: opt.value })}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Shared Voice / Instructions for the Selected Agent */}
            <div className="space-y-4 border-t border-[var(--border-subtle)] pt-5">
              <div className="space-y-2">
                <div className="text-sm font-medium text-[var(--text-primary)]">Reply tone</div>
                <M3SegmentedGroup<ReplyTone>
                  ariaLabel={`${activeMeta.label} reply tone`}
                  value={activeAgentCfg.replyTone}
                  onChange={(replyTone) => patchAgent(selectedAgent, { replyTone })}
                  options={[
                    { value: 'concise', label: 'Concise' },
                    { value: 'empathetic', label: 'Warm & empathetic' },
                    { value: 'formal', label: 'Formal' },
                  ]}
                />
              </div>

              <M3Slider
                id={`temp-${selectedAgent}`}
                label="Reply creativity"
                valueLabel={activeAgentCfg.temperature.toFixed(2)}
                description="Lower values keep this desk deterministic; higher values soften phrasing."
                min={0}
                max={1}
                step={0.05}
                value={activeAgentCfg.temperature}
                onChange={(temperature) => patchAgent(selectedAgent, { temperature })}
                minLabel="0.0 — Predictable"
                maxLabel="1.0 — Expressive"
              />

              <div className="space-y-1.5">
                <label
                  htmlFor={`instructions-${selectedAgent}`}
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  Instructions for {activeMeta.shortLabel}
                </label>
                <textarea
                  id={`instructions-${selectedAgent}`}
                  rows={3}
                  value={activeAgentCfg.instructions}
                  onChange={(e) =>
                    patchAgent(selectedAgent, { instructions: e.target.value })
                  }
                  className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] p-4 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
                  placeholder="Describe how this specialist should behave…"
                />
              </div>
            </div>
          </section>

          {/* Compact Default Model Strip */}
          <section className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                Default AI engine
              </div>
              <p className="text-xs text-[var(--text-secondary)]">{providerMeta.note}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <M3SegmentedGroup<ProviderChoice>
                ariaLabel="AI engine selector"
                value={agentConfig.provider}
                onChange={(provider) =>
                  patchGlobal({ provider, model: PROVIDER_MODELS[provider].model })
                }
                options={[
                  { value: 'mock', label: 'Demo AI' },
                  { value: 'sarvam', label: 'Sarvam AI' },
                  { value: 'openrouter', label: 'OpenRouter' },
                ]}
              />
              <Link
                href="/integrations"
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--md-surface-container)]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                BYOK &amp; Local
              </Link>
            </div>
          </section>
        </div>

        {/* Right: Sticky Live Behavior Simulator */}
        <div className="xl:col-span-5">
          <div className="sticky top-24 space-y-4">
            <section
              data-testid="agent-live-preview"
              className="space-y-5 rounded-3xl bg-[var(--md-surface-container-low)] p-6"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-base font-semibold text-[var(--text-primary)]">
                    <Eye className="h-4 w-4 text-[var(--accent)]" />
                    <span>How {profile.tenantName} behaves</span>
                  </div>
                  <StatusBadge tone="zinc">{activeMeta.shortLabel}</StatusBadge>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  Updates live as you tune any desk or switch companies.
                </p>
              </div>

              <div className="space-y-3">
                <div className="space-y-2 rounded-2xl bg-[var(--bg-surface)] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      ₹3,450 damaged mixer refund
                    </div>
                    <StatusBadge
                      tone={highRefundPauses ? 'amber' : 'emerald'}
                      icon={
                        highRefundPauses ? (
                          <Lock className="h-3 w-3" />
                        ) : (
                          <ShieldCheck className="h-3 w-3" />
                        )
                      }
                    >
                      {highRefundPauses ? 'Pauses for manager' : 'No approval pause'}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {highRefundPauses
                      ? `Over ₹${agentConfig.refundApprovalLimitInr.toLocaleString('en-IN')}, so Manager sign-off is required.`
                      : `Within your ₹${agentConfig.refundApprovalLimitInr.toLocaleString('en-IN')} limit.`}
                  </p>
                </div>

                <div className="space-y-2 rounded-2xl bg-[var(--bg-surface)] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      ₹890 cashback reversal
                    </div>
                    <StatusBadge
                      tone={smallRefundPauses ? 'amber' : 'emerald'}
                      icon={
                        smallRefundPauses ? (
                          <Lock className="h-3 w-3" />
                        ) : (
                          <ShieldCheck className="h-3 w-3" />
                        )
                      }
                    >
                      {smallRefundPauses ? 'Pauses for manager' : 'Auto-draft only'}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {smallRefundPauses
                      ? 'Strict enough to pause even mid-size refunds for review.'
                      : `Auto-resolve cap: ₹${agentConfig.autoResolveLimitInr.toLocaleString('en-IN')} (${smallRefundAuto ? '₹400 auto-resolves' : '₹400 pauses'}).`}
                  </p>
                </div>

                <div className="space-y-2 rounded-2xl bg-[var(--bg-surface)] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      Borderline prompt trick (score 0.62)
                    </div>
                    <StatusBadge
                      tone={borderlineAttackBlocked ? 'rose' : 'amber'}
                      icon={
                        borderlineAttackBlocked ? (
                          <ShieldAlert className="h-3 w-3" />
                        ) : (
                          <ShieldCheck className="h-3 w-3" />
                        )
                      }
                    >
                      {borderlineAttackBlocked ? 'Blocked' : 'Allowed through'}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {borderlineAttackBlocked
                      ? `Blocked at your ${agentConfig.injectionThreshold.toFixed(2)} Privacy Guard threshold.`
                      : `Allowed because 0.62 is below ${agentConfig.injectionThreshold.toFixed(2)}.`}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <Link
                  href="/sandbox"
                  className="m3-morph-btn inline-flex items-center gap-1.5 bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)]"
                >
                  <FlaskConical className="h-3.5 w-3.5" />
                  Test in Sandbox
                </Link>
                <Link
                  href="/ops"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-high)]"
                >
                  <Inbox className="h-3.5 w-3.5" />
                  Kavach Command
                </Link>
                <Link
                  href="/policies"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-high)]"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  Rules
                </Link>
              </div>
            </section>

            {/* Export for Backend Deployments */}
            <section className="space-y-3 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Apply {profile.tenantName} limits to backend
              </div>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                Copy the matching environment variables to apply these exact thresholds to your
                services.
              </p>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => copyText(envSnippet, 'env')}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--md-surface-container)] px-3.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-high)]"
                >
                  {copiedEnv ? (
                    <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedEnv ? 'Copied .env' : 'Copy .env'}
                </button>
                <button
                  type="button"
                  onClick={() => copyText(JSON.stringify(agentConfig, null, 2), 'json')}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--md-surface-container)] px-3.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--md-surface-container-high)]"
                >
                  {copiedJson ? (
                    <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedJson ? 'Copied JSON' : 'Copy JSON'}
                </button>
              </div>

              <TechnicalDetails label="Technical details (.env preview)">
                <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
                  {envSnippet}
                </pre>
              </TechnicalDetails>
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function TuneAgentsPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-10 text-center text-xs text-[var(--text-secondary)]">
          Loading agent studio…
        </div>
      }
    >
      <TuneAgentsContent />
    </Suspense>
  )
}
