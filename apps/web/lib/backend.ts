import type { NextRequest } from 'next/server'
import { DEMO_SESSION_COOKIE } from './auth-constants'
import { createServerSupabaseClient } from './supabase/server'
import { DEMO_PROFILE_COOKIE, getDemoProfileById, getDemoProfileByTenantAndRole } from './tenants'
import type { DemoProfile, UserRole } from './types'

export interface RequestIdentity {
  tenantId: string
  userRole: UserRole
  userId: string
  requestId: string
  authorization?: string | null
  profile: DemoProfile
}

export function getGatewayBaseUrl(): string | null {
  const env = process.env.DPDP_GATEWAY_URL?.trim()
  if (env) return env.replace(/\/$/, '')
  if (process.env.VERCEL === '1') return null
  return 'http://localhost:8001'
}

export function getOpsAgentBaseUrl(): string | null {
  const env = process.env.OPS_AGENT_URL?.trim()
  if (env) return env.replace(/\/$/, '')
  if (process.env.VERCEL === '1') return null
  return 'http://localhost:8002'
}

export function isDemoModeEnabled(): boolean {
  return process.env.NEXT_PUBLIC_DEMO_MODE === 'true'
}

export function isDemoSessionRequest(req: NextRequest): boolean {
  return req.cookies.get(DEMO_SESSION_COOKIE)?.value === '1'
}

export async function getSupabaseAccessToken(): Promise<string | null> {
  try {
    const supabase = await createServerSupabaseClient()
    if (!supabase) return null
    const {
      data: { session },
    } = await supabase.auth.getSession()
    return session?.access_token ?? null
  } catch {
    return null
  }
}

export function verifyCsrfOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin')
  if (!origin) return true // Non-browser / same-origin server calls
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host')
  if (!host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export function resolveRequestIdentity(req: NextRequest): RequestIdentity {
  const demoMode = isDemoModeEnabled()
  const cookieId = demoMode ? req.cookies.get(DEMO_PROFILE_COOKIE)?.value : undefined
  const cookieProfile = getDemoProfileById(cookieId)

  // B2-1: Never trust caller-supplied X-Tenant-Id / X-User-Role / X-User-Id outside demo mode.
  const headerTenant = demoMode ? req.headers.get('x-tenant-id')?.trim() : undefined
  const headerRole = demoMode ? req.headers.get('x-user-role')?.trim() : undefined
  const headerUser = demoMode ? req.headers.get('x-user-id')?.trim() : undefined
  const headerReqId = req.headers.get('x-request-id')?.trim()

  const tenantId = headerTenant || cookieProfile.tenantId
  const userRole: UserRole =
    headerRole === 'approver' || headerRole === 'agent' ? headerRole : cookieProfile.role
  const userId = headerUser || cookieProfile.userId
  const requestId = headerReqId || `req_${crypto.randomUUID().slice(0, 8)}`
  const authorization = req.headers.get('authorization')

  return {
    tenantId,
    userRole,
    userId,
    requestId,
    authorization,
    profile: getDemoProfileByTenantAndRole(tenantId, userRole),
  }
}

export function buildUpstreamHeaders(
  identity: RequestIdentity,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Request-Id': identity.requestId,
    ...extra,
  }
  if (isDemoModeEnabled()) {
    headers['X-Tenant-Id'] = identity.tenantId
    headers['X-User-Role'] = identity.userRole
    headers['X-User-Id'] = identity.userId
  }
  if (identity.authorization) {
    headers.Authorization = identity.authorization
  }
  return headers
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 2500
): Promise<Response> {
  return fetch(url, {
    ...init,
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  })
}

export function isReachabilityStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504
}
