import { NextRequest, NextResponse } from 'next/server'
import {
  buildUpstreamHeaders,
  fetchWithTimeout,
  getGatewayBaseUrl,
  isReachabilityStatus,
  resolveRequestIdentity,
} from '@/lib/backend'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const identity = resolveRequestIdentity(req)
  const body = await req.json().catch(() => ({}))

  const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : 'local'
  const base_url = typeof body.base_url === 'string' ? body.base_url.trim() : ''
  const api_key = typeof body.api_key === 'string' ? body.api_key.trim() : ''
  const model = typeof body.model === 'string' ? body.model.trim() : ''

  const gwUrl = getGatewayBaseUrl()
  if (!gwUrl) {
    return NextResponse.json(
      {
        ok: false,
        provider,
        base_url,
        models: [],
        latency_ms: 0,
        message: 'DPDP_GATEWAY_URL is not configured on this server.',
      },
      { status: 503 }
    )
  }

  try {
    const res = await fetchWithTimeout(
      `${gwUrl}/v1/providers/test`,
      {
        method: 'POST',
        headers: buildUpstreamHeaders(identity, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          provider,
          base_url: base_url || undefined,
          api_key: api_key || undefined,
          model: model || undefined,
        }),
      },
      15000
    )

    if (isReachabilityStatus(res.status)) {
      const detail = await res.json().catch(() => null)
      if (detail && typeof detail.message === 'string') {
        return NextResponse.json(detail, { status: res.status })
      }
      return NextResponse.json(
        {
          ok: false,
          provider,
          base_url,
          models: [],
          latency_ms: 0,
          message: 'Privacy proxy (dpdp-gateway) could not reach the model endpoint.',
        },
        { status: res.status }
      )
    }

    const data = await res.json().catch(() => ({
      ok: false,
      provider,
      base_url,
      models: [],
      latency_ms: 0,
      message: `Unexpected response from dpdp-gateway (HTTP ${res.status}).`,
    }))
    return NextResponse.json(data, { status: res.status })
  } catch (err) {
    console.error('[api/providers/test] failed to reach dpdp-gateway:', err)
    return NextResponse.json(
      {
        ok: false,
        provider,
        base_url,
        models: [],
        latency_ms: 0,
        message:
          'Privacy proxy (dpdp-gateway) is offline or unreachable. Start dpdp-gateway first to test model connections.',
      },
      { status: 503 }
    )
  }
}
