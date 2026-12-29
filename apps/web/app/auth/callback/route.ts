import { NextRequest, NextResponse } from 'next/server'
import { DEMO_SESSION_COOKIE, sanitizeNextPath } from '@/lib/auth-constants'
import { createServerSupabaseClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code')
  const nextPath = sanitizeNextPath(req.nextUrl.searchParams.get('next'), '/ops')
  const origin = req.nextUrl.origin

  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=missing_code`)
  }

  const supabase = await createServerSupabaseClient()
  if (!supabase) {
    return NextResponse.redirect(`${origin}/login?error=auth_not_configured`)
  }

  const { error } = await supabase.auth.exchangeCodeForSession(code)
  if (error) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent(error.message.slice(0, 120))}`
    )
  }

  // Clear any prior demo cookie once a real Supabase session is established.
  const res = NextResponse.redirect(`${origin}${nextPath}`)
  res.cookies.set(DEMO_SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  })
  return res
}
