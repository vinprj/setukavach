export const ROUTE_LABELS: Record<string, string> = {
  '/': 'Home',
  '/overview': 'Overview',
  '/login': 'Sign in',
  '/ops': 'Kavach Command',
  '/sandbox': 'Privacy Sandbox',
  '/chat': 'Setu Chat',
  '/compare': 'Compare Models',
  '/agents': 'Tune Agents',
  '/policies': 'Rules & Policies',
  '/evals': 'Safety Checks',
  '/audit': 'Activity Log',
  '/usage': 'Usage & Quotas',
  '/integrations': 'API & Connections',
  '/account': 'Account & Team',
  '/appearance': 'Appearance',
}

/**
 * Fallback parent routes used ONLY when a user opens a page directly
 * (empty in-app navigation stack and no explicit ?from= target).
 * Top-level sidebar pages omit an entry so Back stays hidden on cold loads.
 */
export const ROUTE_PARENTS: Record<string, string> = {
  '/agents': '/ops',
  '/account': '/overview',
  '/appearance': '/overview',
}

export function normalizePathname(path: string): string {
  if (!path) return '/'
  const clean = path.split('?')[0]?.split('#')[0] || '/'
  if (clean.length > 1 && clean.endsWith('/')) {
    return clean.slice(0, -1)
  }
  return clean
}

export function getRouteLabel(hrefOrPathname: string): string {
  const pathname = normalizePathname(hrefOrPathname)
  if (ROUTE_LABELS[pathname]) return ROUTE_LABELS[pathname]
  const matched = Object.keys(ROUTE_LABELS)
    .filter((key) => key !== '/')
    .sort((a, b) => b.length - a.length)
    .find((key) => pathname.startsWith(`${key}/`))
  return matched ? ROUTE_LABELS[matched] : 'Overview'
}

export function isSafeInternalHref(raw: string | null | undefined): raw is string {
  if (!raw) return false
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/')) return false
  if (trimmed.startsWith('//')) return false
  if (trimmed.includes('://')) return false
  return true
}
