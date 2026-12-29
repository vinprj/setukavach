import { NextRequest, NextResponse } from 'next/server'
import { DEMO_SESSION_COOKIE } from '@/lib/auth-constants'
import { verifyCsrfOrigin } from '@/lib/backend'
import { ACME_TENANT_ID, DEMO_PROFILE_COOKIE } from '@/lib/tenants'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) {
    return NextResponse.json({ error: { message: 'CSRF origin mismatch.' } }, { status: 403 })
  }

  const res = NextResponse.json({ ok: true, mode: 'demo', tenant_id: ACME_TENANT_ID })
  const isProd = process.env.NODE_ENV === 'production'

  res.cookies.set(DEMO_SESSION_COOKIE, '1', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 60 * 60 * 24, // 24 hours
  })
  // Default 1-click demo visitors into the safe least-privilege Agent role on synthetic Acme FinOps.
  res.cookies.set(DEMO_PROFILE_COOKIE, 'acme-agent', {
    httpOnly: false,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 60 * 60 * 24,
  })
  return res
}
