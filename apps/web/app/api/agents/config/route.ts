import { NextRequest, NextResponse } from 'next/server'
import {
  buildUpstreamHeaders,
  fetchWithTimeout,
  getOpsAgentBaseUrl,
  isReachabilityStatus,
  resolveRequestIdentity,
  verifyCsrfOrigin,
} from '@/lib/backend'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const identity = resolveRequestIdentity(req)
  const tenantId = identity.tenantId
  const opsUrl = getOpsAgentBaseUrl()

  if (opsUrl) {
    try {
      const res = await fetchWithTimeout(
        `${opsUrl}/v1/agents/config?tenant_id=${encodeURIComponent(tenantId)}`,
        { headers: buildUpstreamHeaders({ ...identity, tenantId }) },
        3500
      )
      if (!isReachabilityStatus(res.status)) {
        const data = await res.json().catch(() => ({}))
        return NextResponse.json(
          { ...data, _source: 'live' },
          { status: res.status, headers: { 'X-Data-Source': 'live' } }
        )
      }
    } catch {
      // Fall through to demo mode
    }
  }

  return NextResponse.json(
    { tenant_id: tenantId, config: null, has_override: false, _source: 'demo' },
    { headers: { 'X-Data-Source': 'demo' } }
  )
}

export async function PUT(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) {
    return NextResponse.json({ error: { message: 'CSRF origin mismatch.' } }, { status: 403 })
  }
  const identity = resolveRequestIdentity(req)
  const body = await req.json().catch(() => ({}))
  const tenantId = identity.tenantId
  const config = body.config && typeof body.config === 'object' ? body.config : {}
  const opsUrl = getOpsAgentBaseUrl()

  if (opsUrl) {
    try {
      const res = await fetchWithTimeout(
        `${opsUrl}/v1/agents/config`,
        {
          method: 'PUT',
          headers: buildUpstreamHeaders(
            { ...identity, tenantId },
            { 'Content-Type': 'application/json' }
          ),
          body: JSON.stringify({ tenant_id: tenantId, config }),
        },
        4500
      )
      if (!isReachabilityStatus(res.status)) {
        const data = await res.json().catch(() => ({}))
        return NextResponse.json(
          { ...data, _source: 'live' },
          { status: res.status, headers: { 'X-Data-Source': 'live' } }
        )
      }
    } catch {
      // Fall through to demo mode
    }
  }

  return NextResponse.json(
    { tenant_id: tenantId, config, has_override: false, _source: 'demo' },
    { headers: { 'X-Data-Source': 'demo' } }
  )
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) {
    return NextResponse.json({ error: { message: 'CSRF origin mismatch.' } }, { status: 403 })
  }
  const identity = resolveRequestIdentity(req)
  const tenantId = identity.tenantId
  const opsUrl = getOpsAgentBaseUrl()

  if (opsUrl) {
    try {
      const res = await fetchWithTimeout(
        `${opsUrl}/v1/agents/config?tenant_id=${encodeURIComponent(tenantId)}`,
        {
          method: 'DELETE',
          headers: buildUpstreamHeaders({ ...identity, tenantId }),
        },
        3500
      )
      if (!isReachabilityStatus(res.status)) {
        const data = await res.json().catch(() => ({}))
        return NextResponse.json(
          { ...data, _source: 'live' },
          { status: res.status, headers: { 'X-Data-Source': 'live' } }
        )
      }
    } catch {
      // Fall through to demo mode
    }
  }

  return NextResponse.json(
    { tenant_id: tenantId, config: null, has_override: false, _source: 'demo' },
    { headers: { 'X-Data-Source': 'demo' } }
  )
}
