import { NextRequest, NextResponse } from 'next/server'
import { DEMO_SESSION_COOKIE } from '@/lib/auth-constants'
import { verifyCsrfOrigin } from '@/lib/backend'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { DEMO_PROFILE_COOKIE } from '@/lib/tenants'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) {
    return NextResponse.json({ error: { message: 'CSRF origin mismatch.' } }, { status: 403 })
  }

  try {
    const supabase = await createServerSupabaseClient()
    if (supabase) {
      await supabase.auth.signOut()
    }
  } catch {
    // Proceed clearing cookies cleanly even if Supabase signOut fails
  }

  const res = NextResponse.json({ ok: true })
  const isProd = process.env.NODE_ENV === 'production'
  res.cookies.set(DEMO_SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 0,
  })
  res.cookies.set(DEMO_PROFILE_COOKIE, '', {
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 0,
  })
  return res
}
