export const DEMO_SESSION_COOKIE = 'setukavach_demo_session'

export function isShelllessPath(pathname: string): boolean {
  return pathname === '/' || pathname === '/login' || pathname.startsWith('/auth/')
}

export function isPublicAppPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/login' ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/sandbox')
  )
}

export function sanitizeNextPath(raw: string | null | undefined, fallback = '/ops'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  // Allow only same-origin relative paths (block protocol-relative //evil.com and absolute URLs).
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback
  }
  return trimmed
}
