import { NextRequest, NextResponse } from 'next/server'
import {
  buildUpstreamHeaders,
  fetchWithTimeout,
  getOpsAgentBaseUrl,
  isReachabilityStatus,
  resolveRequestIdentity,
} from '@/lib/backend'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const identity = resolveRequestIdentity(req)
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const message = typeof body.message === 'string' ? body.message : ''
  const recent_messages = Array.isArray(body.recent_messages)
    ? body.recent_messages
        .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        .slice(-8)
    : []

  if (!message.trim()) {
    return NextResponse.json(
      { error: { type: 'bad_request', message: 'message is required' } },
      { status: 400 }
    )
  }

  const opsUrl = getOpsAgentBaseUrl()
  if (opsUrl) {
    try {
      const res = await fetchWithTimeout(
        `${opsUrl}/v1/chat/prepare`,
        {
          method: 'POST',
          headers: buildUpstreamHeaders(identity, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            message,
            tenant_id: identity.tenantId,
            recent_messages,
          }),
        },
        15000
      )
      if (!isReachabilityStatus(res.status)) {
        const data = await res.json().catch(() => ({}))
        return NextResponse.json(
          { ...data, _source: 'live' },
          { status: res.status, headers: { 'X-Data-Source': 'live' } }
        )
      }
    } catch (err) {
      console.error('[api/chat/prepare] ops-agent unreachable:', err)
    }
  }

  // Graceful fallback when ops-agent is offline (chat still works via dpdp-gateway alone).
  return NextResponse.json(
    {
      blocked: false,
      matched_rules: [],
      tool_events: [],
      created_ticket: null,
      pending_run: null,
      policy_chunks: [],
      system_addendum: '',
      _source: 'demo',
    },
    { headers: { 'X-Data-Source': 'demo' } }
  )
}
