import { NextRequest, NextResponse } from 'next/server'
import {
  buildUpstreamHeaders,
  fetchWithTimeout,
  getGatewayBaseUrl,
  isReachabilityStatus,
  resolveRequestIdentity,
} from '@/lib/backend'
import { redactTextLocal } from '@/lib/demo-data'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const identity = resolveRequestIdentity(req)
  const body = await req.json().catch(() => ({}))
  const text = typeof body.text === 'string' ? body.text : ''
  const storeVault = Boolean(body.store_vault)
  const sessionId = typeof body.session_id === 'string' ? body.session_id.trim() : ''

  if (!text.trim()) {
    return NextResponse.json(
      { error: { type: 'bad_request', message: 'text is required' } },
      { status: 400 }
    )
  }

  const gwUrl = getGatewayBaseUrl()
  if (gwUrl) {
    try {
      const extraHeaders: Record<string, string> = { 'Content-Type': 'application/json' }
      if (sessionId) {
        extraHeaders['X-Session-Id'] = sessionId
      }
      const res = await fetchWithTimeout(
        `${gwUrl}/v1/redact`,
        {
          method: 'POST',
          headers: buildUpstreamHeaders(identity, extraHeaders),
          body: JSON.stringify({
            text,
            tenant_id: identity.tenantId,
            request_id: identity.requestId,
            store_vault: storeVault,
          }),
        },
        5000
      )
      if (!isReachabilityStatus(res.status)) {
        const data = await res.json().catch(() => ({}))
        return NextResponse.json(
          { ...data, _source: 'live' },
          { status: res.status, headers: { 'X-Data-Source': 'live' } }
        )
      }
    } catch {
      // Fall through to demo redactor
    }
  }

  const result = redactTextLocal(text, 'redact')
  return NextResponse.json(result, { headers: { 'X-Data-Source': 'demo' } })
}
