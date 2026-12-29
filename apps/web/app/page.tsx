import React from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  CheckCircle2,
  FlaskConical,
  Lock,
  Mail,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react'
import { ThemeControlGroup } from '@/components/ThemeControlGroup'
import { TryDemoButton } from '@/components/TryDemoButton'

const PILLARS = [
  {
    icon: ShieldCheck,
    title: 'Redact Indian PII before the model',
    body: 'Detects Verhoeff-validated Aadhaar, PAN, UPI VPAs, +91 phones, and IFSC/bank identifiers across English, Hinglish, and noisy OCR text — replacing them with tenant-scoped AES-256-GCM vault tokens.',
  },
  {
    icon: ShieldAlert,
    title: 'Block prompt injection patterns',
    body: 'Catches direct and indirect override attempts in English and Hinglish before they hit your LLM or trigger write tools.',
  },
  {
    icon: UserCheck,
    title: 'Keep risky actions human-approved',
    body: 'Tiered autonomy auto-handles verified low-risk lookups while pausing high-value refunds, UPI changes, fraud flags, and DPDP erasure requests for manager sign-off.',
  },
]

const SECURITY_GATES = [
  'Structured Indian PII Raw Leak Rate == 0.0%',
  'Hinglish & OCR PII Recall >= 95%',
  'Prompt Injection Block Rate (EN + Hinglish) >= 90%',
  'Cross-Tenant RLS Leaks == 0',
  'HITL Write-Tool Interrupt Compliance == 100%',
  'Zero-PII Proxy & Single-Use Approval JTIs',
]

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Top navigation */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-[1160px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="m3-shape-mark flex h-9 w-9 items-center justify-center rounded-2xl bg-[var(--accent)] text-[var(--accent-on)]">
              <ShieldCheck className="h-5 w-5" strokeWidth={2.2} />
            </div>
            <span className="text-base font-bold tracking-tight">SetuKavach</span>
          </Link>

          <div className="flex items-center gap-2.5">
            <Link
              href="/sandbox"
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--md-surface-container-low)] hover:text-[var(--text-primary)]"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Public sandbox
            </Link>
            <ThemeControlGroup />
            <Link
              href="/login"
              className="m3-morph-btn inline-flex items-center gap-1.5 bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)]"
            >
              Sign in
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1160px] px-4 py-14 sm:px-6 sm:py-20 lg:px-8 space-y-16">
        {/* Hero */}
        <section className="max-w-3xl space-y-6 animate-enter">
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-1 text-xs font-semibold text-[var(--accent-ink)]">
            <Lock className="h-3.5 w-3.5" />
            DPDP-aligned privacy gateway &amp; multi-tenant ops agent
          </div>

          <h1 className="text-4xl font-bold tracking-tight leading-[1.12] sm:text-5xl">
            Keep customer data private and risky AI actions supervised.
          </h1>

          <p className="max-w-2xl text-base leading-relaxed text-[var(--text-secondary)] sm:text-lg">
            SetuKavach sits between your support team and LLM providers. It replaces sensitive
            Indian IDs with encrypted vault tokens, blocks prompt tricks, and pauses refunds or bank
            changes until a manager approves them.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link
              href="/login"
              className="m3-morph-btn inline-flex items-center gap-2 bg-[var(--accent)] px-6 py-2.5 text-sm font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)]"
            >
              <Mail className="h-4 w-4" />
              Sign in with magic link
            </Link>

            <TryDemoButton next="/ops" label="Try 1-click demo" variant="tonal" />

            <Link
              href="/sandbox"
              className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
            >
              Open public sandbox
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          <p className="text-xs text-[var(--text-secondary)]">
            Demo access uses 100% synthetic Acme FinOps data in an isolated preview session — no
            signup or personal data required.
          </p>
        </section>

        {/* Core pillars */}
        <section className="grid gap-4 md:grid-cols-3">
          {PILLARS.map((item) => {
            const Icon = item.icon
            return (
              <div
                key={item.title}
                className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-3"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                  <Icon className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold tracking-tight">{item.title}</h2>
                <p className="text-sm leading-relaxed text-[var(--text-secondary)]">{item.body}</p>
              </div>
            )
          })}
        </section>

        {/* Release gates & honest limits */}
        <section className="grid gap-4 lg:grid-cols-5">
          <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4 lg:col-span-3">
            <div className="space-y-1">
              <h2 className="text-base font-semibold">Hardened with automated release gates</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Verified with Supabase JWT auth, strict Postgres RLS, single-use HMAC approval
                tokens, and isolated edge routing.
              </p>
            </div>
            <ul className="grid gap-2.5 sm:grid-cols-2">
              {SECURITY_GATES.map((gate) => (
                <li key={gate} className="flex items-start gap-2 text-xs text-[var(--text-primary)]">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>{gate}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-3xl border border-amber-200 bg-amber-50/70 p-6 space-y-3 dark:border-amber-500/30 dark:bg-amber-500/[0.08] lg:col-span-2">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              Honest coverage limits
            </h2>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              <strong className="font-semibold text-[var(--text-primary)]">Detected now:</strong>{' '}
              Aadhaar (Verhoeff-checked), PAN, UPI VPAs, +91 phones, IFSC, and bank account
              numbers.
            </p>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              <strong className="font-semibold text-[var(--text-primary)]">Not guaranteed yet:</strong>{' '}
              free-form person names, postal addresses (e.g. &ldquo;flat 402, Andheri West&rdquo;),
              and personal emails unless optional NER / email scrubbers are enabled.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div className="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-3 px-4 py-6 text-xs text-[var(--text-secondary)] sm:px-6 lg:px-8">
          <span>SetuKavach — Reference implementation with 100% synthetic data.</span>
          <div className="flex items-center gap-4">
            <Link href="/sandbox" className="hover:text-[var(--text-primary)]">
              Sandbox
            </Link>
            <Link href="/login" className="hover:text-[var(--text-primary)]">
              Sign in
            </Link>
          </div>
        </div>
      </footer>
    </div>
  )
}
