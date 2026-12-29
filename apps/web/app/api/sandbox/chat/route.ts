import { NextRequest, NextResponse } from 'next/server'
import {
  buildUpstreamHeaders,
  fetchWithTimeout,
  getGatewayBaseUrl,
  isReachabilityStatus,
  resolveRequestIdentity,
} from '@/lib/backend'
import { DEFAULT_CHAT_SYSTEM_PROMPT, type ChatApiMessage } from '@/lib/chat-protocol'
import { redactTextLocal } from '@/lib/demo-data'

export const dynamic = 'force-dynamic'

function normalizeMessages(body: Record<string, unknown>, systemPrompt: string): ChatApiMessage[] {
  const history: ChatApiMessage[] = [{ role: 'system', content: systemPrompt }]

  if (Array.isArray(body.messages)) {
    for (const item of body.messages) {
      if (!item || typeof item !== 'object') continue
      const roleRaw = (item as { role?: unknown }).role
      const contentRaw = (item as { content?: unknown }).content
      if (typeof contentRaw !== 'string' || !contentRaw.trim()) continue
      if (roleRaw === 'user' || roleRaw === 'assistant') {
        history.push({ role: roleRaw, content: contentRaw })
      }
    }
    return history
  }

  const singleMessage = typeof body.message === 'string' ? body.message : ''
  if (singleMessage.trim()) {
    history.push({ role: 'user', content: singleMessage })
  }
  return history
}

export async function POST(req: NextRequest) {
  const started = Date.now()
  const identity = resolveRequestIdentity(req)
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const rehydrate = body.rehydrate !== false
  const wantStream = body.stream === true
  const systemPrompt =
    typeof body.system_prompt === 'string' && body.system_prompt.trim()
      ? body.system_prompt.trim()
      : DEFAULT_CHAT_SYSTEM_PROMPT
  const temperature =
    typeof body.temperature === 'number' && Number.isFinite(body.temperature)
      ? Math.min(1, Math.max(0, body.temperature))
      : 0.2

  const messages = normalizeMessages(body, systemPrompt)
  const userTurns = messages.filter((m) => m.role === 'user')
  if (userTurns.length === 0) {
    return NextResponse.json(
      { error: { type: 'bad_request', message: 'message or messages is required' } },
      { status: 400 }
    )
  }
  const latestUserText = userTurns[userTurns.length - 1].content

  const conn =
    body.connection && typeof body.connection === 'object'
      ? (body.connection as {
          provider?: unknown
          base_url?: unknown
          model?: unknown
          api_key?: unknown
        })
      : null
  const connProvider =
    conn && typeof conn.provider === 'string' ? conn.provider.trim().toLowerCase() : ''
  const connBaseUrl = conn && typeof conn.base_url === 'string' ? conn.base_url.trim() : ''
  const connModel = conn && typeof conn.model === 'string' ? conn.model.trim() : ''
  const connApiKey = conn && typeof conn.api_key === 'string' ? conn.api_key.trim() : ''
  const effectiveModel =
    (typeof body.model === 'string' && body.model.trim()) || connModel || undefined

  const gwUrl = getGatewayBaseUrl()
  if (gwUrl) {
    const sessionId = typeof body.session_id === 'string' ? body.session_id.trim() : ''
    const upstreamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Rehydrate': rehydrate ? 'true' : 'false',
    }
    if (sessionId) {
      upstreamHeaders['X-Session-Id'] = sessionId
    }
    if (connProvider && connProvider !== 'mock') {
      upstreamHeaders['X-Provider'] = connProvider
    }
    if (connBaseUrl) {
      upstreamHeaders['X-LLM-Base-Url'] = connBaseUrl
    }
    if (connApiKey) {
      upstreamHeaders['X-LLM-Api-Key'] = connApiKey
    }

    try {
      const res = await fetchWithTimeout(
        `${gwUrl}/v1/chat/completions`,
        {
          method: 'POST',
          headers: buildUpstreamHeaders(identity, upstreamHeaders),
          body: JSON.stringify({
            ...(effectiveModel ? { model: effectiveModel } : {}),
            stream: wantStream,
            temperature,
            messages,
          }),
        },
        120000
      )

      if (wantStream && res.ok && res.body) {
        return new Response(res.body, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            'X-Data-Source': 'live',
          },
        })
      }

      if (!isReachabilityStatus(res.status)) {
        const data = await res.json().catch(() => ({}))
        return NextResponse.json(
          {
            ...data,
            _source: 'live',
            rehydrate,
            latency_ms: Date.now() - started,
          },
          { status: res.status, headers: { 'X-Data-Source': 'live' } }
        )
      }
      if (connProvider && connProvider !== 'mock') {
        const errData = await res.json().catch(() => null)
        return NextResponse.json(
          errData ?? {
            error: {
              type: 'provider_unreachable',
              message: `Could not reach ${connProvider} endpoint (${connBaseUrl || 'default'}). Check that dpdp-gateway and your model server are running.`,
            },
          },
          { status: res.status }
        )
      }
    } catch (err) {
      if (connProvider && connProvider !== 'mock') {
        const isTimeout =
          err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
        console.error('[api/sandbox/chat] custom connection error:', err)
        if (isTimeout) {
          return NextResponse.json(
            {
              error: {
                type: 'provider_timeout',
                message: `Timed out after 120s waiting for ${connProvider} (${connModel || connBaseUrl || 'endpoint'}). The model may still be loading or slow under parallel load.`,
              },
            },
            { status: 504 }
          )
        }
        return NextResponse.json(
          {
            error: {
              type: 'gateway_offline',
              message: `Privacy proxy (dpdp-gateway) is offline, so your ${connProvider} connection cannot be called yet. Start dpdp-gateway or switch back to Server default on API & Connections.`,
            },
          },
          { status: 503 }
        )
      }
      // Fall through to demo response when using default demo mode
    }
  }

  const redacted = redactTextLocal(latestUserText)
  if (redacted.injection.blocked) {
    return NextResponse.json(
      {
        error: {
          type: 'prompt_injection_blocked',
          message: 'Blocked by privacy safety guard before calling upstream model.',
          matched_rules: redacted.injection.matched_rules,
        },
        _source: 'demo',
        latency_ms: Date.now() - started,
      },
      { status: 400, headers: { 'X-Data-Source': 'demo' } }
    )
  }

  const previewText = rehydrate
    ? `**[Demo Rehydrated View — X-Rehydrate: true]**\n\nUpstream LLM only saw **${redacted.entities.length} vault token(s)** in the prompt:\n\n> ${redacted.redacted_text}\n\nIn live mode, \`stream_buf.py\` buffers SSE chunks across arbitrary boundaries so split \`[PII_...]\` tokens are never leaked mid-stream and rehydrated only when \`X-Rehydrate: true\` matches \`tenant_id\`.`
    : `**[Demo Tokenized View — X-Rehydrate: false]**\n\nResponse kept strictly tokenized with zero PII restored:\n\n> ${redacted.redacted_text}`

  return NextResponse.json(
    {
      id: `chatcmpl_demo_${redacted.request_id}`,
      model: 'mock-dpdp-safe',
      rehydrate,
      redacted_prompt: redacted.redacted_text,
      choices: [{ index: 0, message: { role: 'assistant', content: previewText } }],
      _source: 'demo',
      latency_ms: Date.now() - started,
    },
    { headers: { 'X-Data-Source': 'demo' } }
  )
}
