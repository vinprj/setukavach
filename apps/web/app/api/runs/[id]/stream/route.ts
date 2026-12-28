import { NextRequest, NextResponse } from 'next/server'
import {
  buildUpstreamHeaders,
  getOpsAgentBaseUrl,
  resolveRequestIdentity,
} from '@/lib/backend'

export const dynamic = 'force-dynamic'

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params
  const identity = resolveRequestIdentity(req)
  const tenantId = req.nextUrl.searchParams.get('tenant_id')?.trim() || identity.tenantId
  const opsUrl = getOpsAgentBaseUrl()

  if (!opsUrl) {
    return NextResponse.json(
      { error: { message: 'ops-agent URL is not configured.' } },
      { status: 503 }
    )
  }

  try {
    const upstream = await fetch(
      `${opsUrl}/v1/runs/${encodeURIComponent(id)}/stream?tenant_id=${encodeURIComponent(tenantId)}`,
      {
        method: 'GET',
        headers: buildUpstreamHeaders({ ...identity, tenantId }),
        cache: 'no-store',
      }
    )
    if (!upstream.ok || !upstream.body) {
      return NextResponse.json(
        { error: { message: `Stream unavailable (HTTP ${upstream.status}).` } },
        { status: upstream.status }
      )
    }
    return new NextResponse(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Data-Source': 'live',
      },
    })
  } catch {
    return NextResponse.json(
      { error: { message: 'Could not reach ops-agent SSE stream.' } },
      { status: 502 }
    )
  }
}
