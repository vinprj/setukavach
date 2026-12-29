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
  const session_id = typeof body.session_id === 'string' ? body.session_id.trim() : undefined
  const active_order_id =
    typeof body.active_order_id === 'string' ? body.active_order_id.trim() : undefined
  const active_ticket_id =
    typeof body.active_ticket_id === 'string' ? body.active_ticket_id.trim() : undefined
  const active_run_id =
    typeof body.active_run_id === 'string' ? body.active_run_id.trim() : undefined
  const messages = Array.isArray(body.messages)
    ? body.messages
        .filter(
          (m): m is { role: 'user' | 'assistant'; content: string } =>
            Boolean(m) &&
            typeof m === 'object' &&
            ((m as { role?: unknown }).role === 'user' ||
              (m as { role?: unknown }).role === 'assistant') &&
            typeof (m as { content?: unknown }).content === 'string' &&
            Boolean(((m as { content: string }).content).trim())
        )
        .slice(-8)
    : []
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
            ...(session_id ? { session_id } : {}),
            ...(messages.length > 0 ? { messages } : {}),
            recent_messages,
            ...(active_order_id ? { active_order_id } : {}),
            ...(active_ticket_id ? { active_ticket_id } : {}),
            ...(active_run_id ? { active_run_id } : {}),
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
