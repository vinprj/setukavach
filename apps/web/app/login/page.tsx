'use client'

import React, { Suspense, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AlertTriangle, ArrowLeft, CheckCircle2, Loader2, Mail, ShieldCheck } from 'lucide-react'
import { ThemeControlGroup } from '@/components/ThemeControlGroup'
import { TryDemoButton } from '@/components/TryDemoButton'
import { sanitizeNextPath } from '@/lib/auth-constants'
import { createBrowserSupabaseClient, isSupabaseConfigured } from '@/lib/supabase/client'

function LoginForm() {
  const searchParams = useSearchParams()
  const nextPath = sanitizeNextPath(searchParams.get('next'), '/ops')
  const urlError = searchParams.get('error')

  const [email, setEmail] = useState('')
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(urlError)

  const supabaseReady = isSupabaseConfigured()

  const handleMagicLink = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = email.trim()
    if (!trimmed) return

    setSending(true)
    setError(null)
    setSent(false)

    const supabase = createBrowserSupabaseClient()
    if (!supabase) {
      setError('Supabase Auth is not configured on this deployment yet. Use the 1-click demo below.')
      setSending(false)
      return
    }

    try {
      const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`
      const { error: otpError } = await supabase.auth.signInWithOtp({
        email: trimmed,
        options: { emailRedirectTo: redirectTo },
      })
      if (otpError) {
        setError(otpError.message)
      } else {
        setSent(true)
      }
    } catch {
      setError('Could not send magic link. Please try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="w-full max-w-md rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 sm:p-8 space-y-6 animate-panel-in">
      <div className="space-y-2 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent)] text-[var(--accent-on)]">
          <ShieldCheck className="h-6 w-6" strokeWidth={2.2} />
        </div>
        <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
          Sign in to SetuKavach
        </h1>
        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
          Enter your work email for a passwordless magic link, or jump straight into the synthetic
          demo workspace.
        </p>
      </div>

      {sent ? (
        <div
          role="status"
          data-testid="magic-link-sent"
          className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-4 text-xs text-emerald-900 space-y-1.5 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
        >
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            Check your email
          </div>
          <p className="leading-relaxed">
            We sent a sign-in link to <strong>{email.trim()}</strong>. Click it to open your
            workspace.
          </p>
        </div>
      ) : (
        <form onSubmit={handleMagicLink} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="login-email" className="text-xs font-semibold text-[var(--text-primary)]">
              Email address
            </label>
            <input
              id="login-email"
              data-testid="login-email-input"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          <button
            type="submit"
            data-testid="send-magic-link-btn"
            disabled={sending || !email.trim()}
            className="m3-morph-btn inline-flex w-full items-center justify-center gap-2 bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Mail className="h-4 w-4" />
            )}
            {sending ? 'Sending link…' : 'Send magic link'}
          </button>

          {!supabaseReady && (
            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
              Note: Supabase public env vars aren&apos;t set in this environment, so magic link
              delivery is unavailable here — use the 1-click demo below.
            </p>
          )}
        </form>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="relative flex items-center py-1">
        <div className="flex-grow border-t border-[var(--border-subtle)]" />
        <span className="mx-3 shrink text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
          or
        </span>
        <div className="flex-grow border-t border-[var(--border-subtle)]" />
      </div>

      <div className="space-y-2.5">
        <TryDemoButton
          next={nextPath}
          label="Continue with 1-click demo"
          variant="tonal"
          className="w-full"
        />
        <p className="text-center text-[11px] leading-relaxed text-[var(--text-secondary)]">
          Opens an isolated synthetic preview workspace (no personal data or live backend writes).
        </p>
      </div>
    </div>
  )
}

export default function LoginPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <header className="flex h-16 items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--md-surface-container-low)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to home
        </Link>
        <ThemeControlGroup />
      </header>

      <main className="flex flex-1 items-center justify-center px-4 pb-16">
        <Suspense
          fallback={
            <div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading sign-in…
            </div>
          }
        >
          <LoginForm />
        </Suspense>
      </main>
    </div>
  )
}
