'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  Loader2,
  Lock,
  PanelLeft,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react'
import { ChatSessionsPanel } from '@/components/ChatSessionsPanel'
import { useDemo } from '@/components/DemoContext'
import { MarkdownView } from '@/components/MarkdownView'
import { M3Button, M3Switch } from '@/components/m3/ExpressiveControls'
import { StatusBadge } from '@/components/StatusBadge'
import {
  CHAT_STARTERS,
  DEFAULT_CHAT_SYSTEM_PROMPT,
  createChatSession,
  deriveContextTitle,
  loadActiveSessionId,
  loadChatSessions,
  loadChatSystemPrompt,
  saveActiveSessionId,
  saveChatSessions,
  saveChatSystemPrompt,
  type ChatApiMessage,
  type ChatCreatedTicket,
  type ChatPendingRun,
  type ChatSession,
  type ChatToolEvent,
  type ChatTurn,
} from '@/lib/chat-protocol'
import { apiFetch } from '@/lib/client-api'
import { getActiveConnectionPayload, type LlmConnection } from '@/lib/llm-connections'
import { getAgentLabel, getChatToolLabel, getEntityLabel, getPendingToolLabel } from '@/lib/plain-language'
import type { DetectedEntity } from '@/lib/types'

export function ChatWorkspace() {
  const { profile, agentConfig, showToast } = useDemo()
  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string>('')
  const [mobileThreadsOpen, setMobileThreadsOpen] = useState(false)
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [rehydrate, setRehydrate] = useState(agentConfig.rehydrateReplies)
  const [useTools, setUseTools] = useState(true)
  const [useStreaming, setUseStreaming] = useState(true)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_CHAT_SYSTEM_PROMPT)
  const [activeConnection, setActiveConnection] = useState<LlmConnection | null>(null)
  const [expandedTurnIds, setExpandedTurnIds] = useState<Record<string, boolean>>({})
  const [decidingRunId, setDecidingRunId] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const loaded = loadChatSessions(profile.tenantId)
    if (loaded.length > 0) {
      const savedActive = loadActiveSessionId(profile.tenantId)
      const initialActive = loaded.some((s) => s.id === savedActive) ? savedActive! : loaded[0].id
      setSessions(loaded)
      setActiveSessionId(initialActive)
    } else {
      const fresh = createChatSession(profile.tenantId)
      setSessions([fresh])
      setActiveSessionId(fresh.id)
      saveChatSessions(profile.tenantId, [fresh])
      saveActiveSessionId(profile.tenantId, fresh.id)
    }
    setActiveConnection(getActiveConnectionPayload(profile.tenantId)?.connection ?? null)
    setExpandedTurnIds({})
    setErrorMsg(null)
  }, [profile.tenantId])

  useEffect(() => {
    setSystemPrompt(loadChatSystemPrompt())
  }, [])

  useEffect(() => {
    setRehydrate(agentConfig.rehydrateReplies)
  }, [agentConfig.rehydrateReplies])

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null,
    [sessions, activeSessionId]
  )
  const turns = activeSession?.turns ?? []

  // Keep inline approval cards synced with ops-agent in case a manager approved/declined on /ops.
  useEffect(() => {
    const unresolvedIds = turns
      .map((t) => t.pendingRun)
      .filter((pr): pr is ChatPendingRun => Boolean(pr && !pr.decision))
      .map((pr) => pr.run_id)
    if (unresolvedIds.length === 0 || !activeSessionId) return

    let cancelled = false
    apiFetch('/api/runs', profile)
      .then(async (res) => (res.ok ? await res.json().catch(() => null) : null))
      .then((data) => {
        if (cancelled || !data) return
        const list: Array<{
          run_id?: string
          id?: string
          status?: string
          decided_by?: string | null
        }> = Array.isArray(data?.runs) ? data.runs : Array.isArray(data) ? data : []
        const byId = new Map(
          list
            .map((r) => [r?.run_id ?? r?.id ?? '', r] as const)
            .filter(([key]) => Boolean(key))
        )

        setSessions((prev) => {
          let changed = false
          const next = prev.map((s) => {
            if (s.id !== activeSessionId) return s
            const updatedTurns = s.turns.map((t) => {
              if (!t.pendingRun || t.pendingRun.decision) return t
              const remote = byId.get(t.pendingRun.run_id)
              if (!remote || (remote.status !== 'completed' && remote.status !== 'rejected')) {
                return t
              }
              changed = true
              const decision: 'approve' | 'reject' =
                remote.status === 'completed' ? 'approve' : 'reject'
              return {
                ...t,
                pendingRun: {
                  ...t.pendingRun,
                  status: remote.status,
                  decision,
                  decided_by: remote.decided_by || 'manager',
                  decision_error: null,
                },
              }
            })
            return changed ? { ...s, turns: updatedTurns } : s
          })
          if (changed) saveChatSessions(profile.tenantId, next)
          return changed ? next : prev
        })
      })
      .catch(() => {
        // Ignore transient sync errors; local snapshot remains visible.
      })

    return () => {
      cancelled = true
    }
  }, [activeSessionId, profile, turns.length])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns.length, sending, activeSessionId])

  const updateSessionList = (next: ChatSession[], nextActiveId = activeSessionId) => {
    setSessions(next)
    saveChatSessions(profile.tenantId, next)
    setActiveSessionId(nextActiveId)
    saveActiveSessionId(profile.tenantId, nextActiveId)
  }

  const setActiveTurns = (
    nextTurns: ChatTurn[],
    targetSessionId: string,
    persist = true,
    nextTitle?: string
  ) => {
    const now = new Date().toISOString()
    setSessions((prev) => {
      const updated = prev.map((s) => {
        if (s.id !== targetSessionId) return s
        const resolvedTitle =
          nextTitle && (s.title === 'New chat' || nextTitle.includes('·'))
            ? nextTitle
            : s.title
        return { ...s, title: resolvedTitle, turns: nextTurns, updatedAt: now }
      })
      updated.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      if (persist) {
        saveChatSessions(profile.tenantId, updated)
      }
      return updated
    })
  }

  const handleNewChat = () => {
    if (sending) return
    const fresh = createChatSession(profile.tenantId)
    updateSessionList([fresh, ...sessions], fresh.id)
    setExpandedTurnIds({})
    setErrorMsg(null)
    setInput('')
    setMobileThreadsOpen(false)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const handleSelectSession = (id: string) => {
    if (sending) return
    setActiveSessionId(id)
    saveActiveSessionId(profile.tenantId, id)
    setExpandedTurnIds({})
    setErrorMsg(null)
    setMobileThreadsOpen(false)
  }

  const handleDeleteSession = (id: string) => {
    if (sending) return
    const remaining = sessions.filter((s) => s.id !== id)
    if (remaining.length === 0) {
      const fresh = createChatSession(profile.tenantId)
      updateSessionList([fresh], fresh.id)
      showToast('Started a fresh chat thread', 'default')
      return
    }
    const nextActive = id === activeSessionId ? remaining[0].id : activeSessionId
    updateSessionList(remaining, nextActive)
    showToast('Thread deleted', 'default')
  }

  const toggleExpand = (id: string) => {
    setExpandedTurnIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const handleHitlDecision = async (
    turnId: string,
    runId: string,
    decision: 'approve' | 'reject'
  ) => {
    const targetSessionId = activeSession?.id
    if (!targetSessionId) return
    setDecidingRunId(runId)
    try {
      const res = await apiFetch(`/api/runs/${encodeURIComponent(runId)}/resume`, profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          comment: `Decided in Privacy Chat by ${profile.userEmail}`,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const msg =
          data?.error?.message ??
          (res.status === 403
            ? 'Switch to an Approver role in the top bar to approve this action.'
            : `Decision failed (HTTP ${res.status}).`)
        const updatedTurns = turns.map((t) =>
          t.id === turnId && t.pendingRun
            ? { ...t, pendingRun: { ...t.pendingRun, decision_error: msg } }
            : t
        )
        setActiveTurns(updatedTurns, targetSessionId, true)
        showToast(msg, 'error')
        return
      }
      const updatedTurns = turns.map((t) =>
        t.id === turnId && t.pendingRun
          ? {
              ...t,
              pendingRun: {
                ...t.pendingRun,
                status: data.status ?? 'completed',
                decision,
                decided_by: profile.userEmail,
                decision_error: null,
              },
            }
          : t
      )
      setActiveTurns(updatedTurns, targetSessionId, true)
      showToast(decision === 'approve' ? 'Action approved' : 'Action rejected', 'success')
    } catch {
      showToast('Could not reach ops-agent to record decision', 'error')
    } finally {
      setDecidingRunId(null)
    }
  }

  const sendMessage = async (rawText: string) => {
    const clean = rawText.trim()
    if (!clean || sending || !activeSession) return

    const active = getActiveConnectionPayload(profile.tenantId)
    if (active?.missingSessionKey) {
      setErrorMsg(
        `API key for "${active.connection.name}" is missing in this tab. Re-add it on API & Connections or switch back to Server default.`
      )
      return
    }

    const targetSessionId = activeSession.id
    const startedAt = Date.now()
    setSending(true)
    setErrorMsg(null)
    setInput('')

    const baseTurns = activeSession.turns
    const priorHistory: ChatApiMessage[] = baseTurns
      .filter((t) => !t.blocked)
      .slice(-12)
      .map((t) => ({
        role: t.role,
        content: t.role === 'user' ? (t.redactedText ?? t.content) : t.content,
      }))

    const userTurnId = `u_${Date.now()}`
    const assistantTurnId = `a_${Date.now() + 1}`
    const optimisticUserTurn: ChatTurn = {
      id: userTurnId,
      role: 'user',
      content: clean,
      ts: new Date().toISOString(),
    }

    setActiveTurns([...baseTurns, optimisticUserTurn], targetSessionId, false)

    let toolEvents: ChatToolEvent[] = []
    let createdTicket: ChatCreatedTicket | null = null
    let pendingRun: ChatPendingRun | null = null
    let systemAddendum = ''
    let activeAgent: string | null = null
    let handoffs: ChatTurn['handoffs'] = undefined
    let autonomyDecision: string | null = null

    try {
      const redactPromise = apiFetch('/api/sandbox/redact', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: clean,
          store_vault: false,
          session_id: activeSession.id,
        }),
      })
        .then(async (res) => (res.ok ? await res.json().catch(() => null) : null))
        .catch(() => null)

      const preparePromise = useTools
        ? apiFetch('/api/chat/prepare', profile, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: clean,
              session_id: activeSession.id,
              messages: priorHistory.slice(-8),
              recent_messages: priorHistory.slice(-6).map((m) => m.content),
              ...(activeSession.activeOrderId ? { active_order_id: activeSession.activeOrderId } : {}),
              ...(activeSession.activeTicketId ? { active_ticket_id: activeSession.activeTicketId } : {}),
              ...(activeSession.activeRunId ? { active_run_id: activeSession.activeRunId } : {}),
            }),
          })
            .then(async (res) => (res.ok ? await res.json().catch(() => null) : null))
            .catch(() => null)
        : Promise.resolve(null)

      const [redactData, prepareData] = await Promise.all([redactPromise, preparePromise])

      const entities: DetectedEntity[] = Array.isArray(redactData?.entities)
        ? redactData.entities
        : []
      const redactedText =
        typeof redactData?.redacted_text === 'string' ? redactData.redacted_text : clean

      const updatedUserTurn: ChatTurn = {
        ...optimisticUserTurn,
        content: redactedText,
        redactedText,
        entities,
        injection: redactData?.injection,
      }

      if (prepareData) {
        toolEvents = Array.isArray(prepareData.tool_events) ? prepareData.tool_events : []
        createdTicket = prepareData.created_ticket ?? null
        pendingRun = prepareData.pending_run ?? null
        systemAddendum =
          typeof prepareData.system_addendum === 'string' ? prepareData.system_addendum : ''
        activeAgent =
          typeof prepareData.active_agent === 'string' ? prepareData.active_agent : null
        handoffs = Array.isArray(prepareData.handoffs) ? prepareData.handoffs : undefined
        autonomyDecision =
          typeof prepareData.autonomy_decision === 'string'
            ? prepareData.autonomy_decision
            : null

        // Persist updated thread pins locally so subsequent turns stay aligned.
        const tc = prepareData.thread_context
        if (tc && typeof tc === 'object') {
          setSessions((prev) => {
            const next = prev.map((s) =>
              s.id === targetSessionId
                ? {
                    ...s,
                    activeOrderId: tc.active_order_id ?? s.activeOrderId,
                    activeTicketId: tc.active_ticket_id ?? s.activeTicketId,
                    activeRunId: tc.active_run_id ?? s.activeRunId,
                    lastSpecialist: tc.last_specialist ?? s.lastSpecialist,
                    taintedOrderIds: Array.isArray(tc.tainted_order_ids)
                      ? tc.tainted_order_ids
                      : s.taintedOrderIds,
                  }
                : s
            )
            saveChatSessions(profile.tenantId, next)
            return next
          })
        }

        if (prepareData.blocked) {
          const rules: string[] = Array.isArray(prepareData.matched_rules)
            ? prepareData.matched_rules
            : ['safety_policy']
          const blockedTurn: ChatTurn = {
            id: assistantTurnId,
            role: 'assistant',
            content: 'Blocked before reaching the AI due to detected prompt injection.',
            blocked: true,
            matchedRules: rules,
            toolEvents,
            source: prepareData._source ?? 'live',
            latencyMs: Date.now() - startedAt,
            ts: new Date().toISOString(),
          }
          const blockedTitle = deriveContextTitle({
            text: clean,
            redactedText,
            blocked: true,
          })
          setActiveTurns(
            [...baseTurns, { ...updatedUserTurn, blocked: true }, blockedTurn],
            targetSessionId,
            true,
            blockedTitle
          )
          return
        }
      }

      const resolvedContextTitle = deriveContextTitle({
        text: clean,
        redactedText,
        createdTicket,
        pendingRun,
        toolEvents,
      })

      const toneDirective =
        agentConfig.replyTone === 'concise'
          ? 'Reply tone: Keep responses crisp, direct, and under 3 short sentences.'
          : agentConfig.replyTone === 'formal'
            ? 'Reply tone: Use formal, compliance-ready corporate language.'
            : 'Reply tone: Use warm, reassuring, plain customer-support language.'

      const effectiveSystemPrompt = systemAddendum
        ? `${systemPrompt}\n\n${toneDirective}\n\n${systemAddendum}`
        : `${systemPrompt}\n\n${toneDirective}`

      const chatRes = await apiFetch('/api/sandbox/chat', profile, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [...priorHistory, { role: 'user', content: clean }],
          session_id: activeSession.id,
          system_prompt: effectiveSystemPrompt,
          temperature: agentConfig.temperature,
          rehydrate,
          stream: useStreaming,
          ...(active ? { connection: active.payload } : {}),
        }),
      })

      const contentType = chatRes.headers.get('content-type') ?? ''
      const headerSource = chatRes.headers.get('x-data-source') ?? undefined

      if (chatRes.ok && contentType.includes('text/event-stream') && chatRes.body) {
        const reader = chatRes.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let accContent = ''
        let accReasoning = ''
        let modelName = activeConnection?.model

        const streamingPlaceholder: ChatTurn = {
          id: assistantTurnId,
          role: 'assistant',
          content: '',
          reasoningContent: '',
          source: headerSource ?? 'live',
          model: modelName,
          toolEvents,
          createdTicket,
          pendingRun,
          activeAgent,
          handoffs,
          autonomyDecision,
          ts: new Date().toISOString(),
        }
        setActiveTurns([...baseTurns, updatedUserTurn, streamingPlaceholder], targetSessionId, false)

        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''

          let changed = false
          for (const rawLine of lines) {
            const line = rawLine.trim()
            if (!line.startsWith('data:')) continue
            const payloadStr = line.slice(5).trim()
            if (!payloadStr || payloadStr === '[DONE]') continue
            try {
              const obj = JSON.parse(payloadStr)
              if (obj?.error?.message) {
                setErrorMsg(String(obj.error.message))
                continue
              }
              if (typeof obj?.model === 'string' && obj.model) {
                modelName = obj.model
              }
              const delta = obj?.choices?.[0]?.delta ?? {}
              if (typeof delta.content === 'string' && delta.content) {
                accContent += delta.content
                changed = true
              }
              if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
                accReasoning += delta.reasoning_content
                changed = true
              }
            } catch {
              // Ignore malformed partial SSE frames
            }
          }

          if (changed) {
            setActiveTurns(
              [
                ...baseTurns,
                updatedUserTurn,
                {
                  ...streamingPlaceholder,
                  content: accContent,
                  reasoningContent: accReasoning || undefined,
                  model: modelName,
                },
              ],
              targetSessionId,
              false
            )
          }
        }

        setActiveTurns(
          [
            ...baseTurns,
            updatedUserTurn,
            {
              ...streamingPlaceholder,
              content: accContent || 'No reply returned.',
              reasoningContent: accReasoning || undefined,
              model: modelName,
              latencyMs: Date.now() - startedAt,
            },
          ],
          targetSessionId,
          true,
          resolvedContextTitle
        )
        return
      }

      const chatData = await chatRes.json().catch(() => ({}))
      const latencyMs =
        typeof chatData?.latency_ms === 'number' ? chatData.latency_ms : Date.now() - startedAt

      if (chatRes.status === 400 && chatData?.error?.type === 'prompt_injection_blocked') {
        const rules: string[] = Array.isArray(chatData.error.matched_rules)
          ? chatData.error.matched_rules
          : ['safety_policy']
        const blockedTurn: ChatTurn = {
          id: assistantTurnId,
          role: 'assistant',
          content: 'Blocked before reaching the AI due to detected prompt injection.',
          blocked: true,
          matchedRules: rules,
          toolEvents,
          source: chatData._source ?? headerSource,
          latencyMs,
          ts: new Date().toISOString(),
        }
        setActiveTurns(
          [...baseTurns, { ...updatedUserTurn, blocked: true }, blockedTurn],
          targetSessionId,
          true,
          'Blocked · Injection attempt'
        )
        return
      }

      if (!chatRes.ok) {
        setErrorMsg(chatData?.error?.message ?? `Chat request failed (HTTP ${chatRes.status}).`)
        setActiveTurns([...baseTurns, updatedUserTurn], targetSessionId, true, resolvedContextTitle)
        return
      }

      const msgObj = chatData?.choices?.[0]?.message ?? {}
      const assistantContent =
        typeof msgObj.content === 'string' && msgObj.content.trim()
          ? msgObj.content
          : 'No reply returned.'
      const reasoningContent =
        typeof msgObj.reasoning_content === 'string' && msgObj.reasoning_content.trim()
          ? msgObj.reasoning_content
          : undefined

      setActiveTurns(
        [
          ...baseTurns,
          updatedUserTurn,
          {
            id: assistantTurnId,
            role: 'assistant',
            content: assistantContent,
            reasoningContent,
            source: chatData._source ?? headerSource,
            latencyMs,
            model: typeof chatData.model === 'string' ? chatData.model : activeConnection?.model,
            toolEvents,
            createdTicket,
            pendingRun,
            activeAgent,
            handoffs,
            autonomyDecision,
            ts: new Date().toISOString(),
          },
        ],
        targetSessionId,
        true,
        resolvedContextTitle
      )
    } catch {
      setErrorMsg('Could not reach the chat endpoint. Check that the privacy gateway is running.')
    } finally {
      setSending(false)
    }
  }

  const handleClearCurrent = () => {
    if (!activeSession || sending) return
    setActiveTurns([], activeSession.id, true)
    setExpandedTurnIds({})
    setErrorMsg(null)
    showToast('Thread cleared', 'default')
  }

  const handleRulesChange = (val: string) => {
    setSystemPrompt(val)
    saveChatSystemPrompt(val)
  }

  const handleResetRules = () => {
    setSystemPrompt(DEFAULT_CHAT_SYSTEM_PROMPT)
    saveChatSystemPrompt(DEFAULT_CHAT_SYSTEM_PROMPT)
    showToast('Reset to default privacy ops rules', 'success')
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      {/* Desktop Sessions / Threads Panel */}
      <div className="hidden lg:block lg:h-[calc(60vh+132px)] lg:min-h-[560px]">
        <ChatSessionsPanel
          sessions={sessions}
          activeSessionId={activeSession?.id ?? ''}
          tenantName={profile.tenantName}
          onSelect={handleSelectSession}
          onCreate={handleNewChat}
          onDelete={handleDeleteSession}
        />
      </div>

      {/* Mobile Collapsible Sessions Panel */}
      {mobileThreadsOpen && (
        <div className="h-[280px] lg:hidden">
          <ChatSessionsPanel
            sessions={sessions}
            activeSessionId={activeSession?.id ?? ''}
            tenantName={profile.tenantName}
            onSelect={handleSelectSession}
            onCreate={handleNewChat}
            onDelete={handleDeleteSession}
            onCloseMobile={() => setMobileThreadsOpen(false)}
          />
        </div>
      )}

      {/* Main Chat Column */}
      <div className="min-w-0 space-y-4">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileThreadsOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-muted)] lg:hidden"
            >
              <PanelLeft className="h-3.5 w-3.5" />
              Threads ({sessions.length})
            </button>

            <button
              type="button"
              onClick={handleNewChat}
              disabled={sending}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:brightness-95 disabled:opacity-50 lg:hidden"
            >
              <Plus className="h-3.5 w-3.5" />
              New
            </button>

            <Link
              href="/integrations"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-border)]"
            >
              <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
              {activeConnection
                ? `${activeConnection.name}${activeConnection.model ? ` · ${activeConnection.model}` : ''}`
                : 'Model: Server default'}
            </Link>

            <button
              type="button"
              onClick={() => setUseTools((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                useTools
                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <Wrench className="h-3.5 w-3.5" />
              Tools {useTools ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={() => setUseStreaming((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                useStreaming
                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Stream {useStreaming ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={() => setRulesOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                rulesOpen
                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Rules
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleClearCurrent}
              disabled={turns.length === 0 || sending}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)] disabled:opacity-45"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>

            <Link
              href="/audit"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)]"
            >
              <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
              Activity Log
            </Link>
          </div>
        </div>

        {/* Collapsible System Rules Drawer */}
        {rulesOpen && (
          <section className="space-y-3 rounded-2xl border border-[var(--accent-border)] bg-[var(--md-surface-container-low)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  System rules (sent on every turn)
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Saved in your browser. Controls privacy behavior, escalation, and reply tone
                  (currently <strong>{agentConfig.replyTone}</strong> from{' '}
                  <Link href="/agents" className="underline hover:opacity-80">
                    Tune Agents
                  </Link>
                  ).
                </p>
              </div>
              <button
                type="button"
                onClick={handleResetRules}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
              >
                <RotateCcw className="h-3 w-3" />
                Reset defaults
              </button>
            </div>
            <textarea
              rows={7}
              value={systemPrompt}
              onChange={(e) => handleRulesChange(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 font-mono text-xs leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
            <div className="border-t border-[var(--border-subtle)] pt-1">
              <M3Switch
                id="chat-rehydrate-switch"
                checked={rehydrate}
                onChange={setRehydrate}
                label="Restore detected values in replies (X-Rehydrate)"
                description="Off keeps [PII_...] tokens strictly visible; On restores original values only in your view."
              />
            </div>
          </section>
        )}

        {/* Conversation Surface */}
        <div className="flex h-[60vh] min-h-[440px] flex-col overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {turns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-5 text-center">
                <div className="space-y-1.5">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <h2 className="text-base font-semibold text-[var(--text-primary)]">
                    {activeSession?.title === 'New chat'
                      ? 'Start a new privacy-protected thread'
                      : activeSession?.title}
                  </h2>
                  <p className="max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                    Each thread keeps isolated history and context. Calls tenant-scoped ops tools
                    while streaming replies safely through the SSE token buffer.
                  </p>
                </div>

                <div className="grid w-full max-w-2xl gap-2 sm:grid-cols-2">
                  {CHAT_STARTERS.map((starter) => (
                    <button
                      key={starter.id}
                      type="button"
                      onClick={() => sendMessage(starter.prompt)}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] p-3.5 text-left transition-colors hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)]/50"
                    >
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {starter.label}
                      </div>
                      <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {starter.prompt}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((turn) => {
                if (turn.role === 'user') {
                  const ents = turn.entities ?? []
                  return (
                    <div key={turn.id} className="flex justify-end">
                      <div className="max-w-[85%] space-y-2 rounded-2xl rounded-tr-sm bg-[var(--accent)] px-4 py-3 text-xs leading-relaxed text-[var(--accent-on)]">
                        <p className="whitespace-pre-wrap break-words">{turn.content}</p>
                        {(ents.length > 0 || turn.blocked) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {ents.map((ent, idx) => (
                              <span
                                key={`${ent.token}-${idx}`}
                                className="rounded-md bg-white/20 px-1.5 py-0.5 text-[10px] font-semibold"
                              >
                                {getEntityLabel(ent.type)} hidden
                              </span>
                            ))}
                            {turn.blocked && (
                              <span className="rounded-md bg-rose-500/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                Blocked
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                }

                if (turn.blocked) {
                  return (
                    <div key={turn.id} className="flex justify-start">
                      <div className="max-w-[85%] space-y-2 rounded-2xl rounded-tl-sm border border-rose-500/30 bg-[var(--md-error-container)] px-4 py-3 text-xs text-rose-900 dark:text-rose-200">
                        <div className="flex items-center gap-1.5 font-semibold">
                          <ShieldAlert className="h-4 w-4" />
                          <span>{turn.content}</span>
                        </div>
                        {turn.matchedRules && turn.matchedRules.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {turn.matchedRules.map((rule) => (
                              <StatusBadge key={rule} tone="rose">
                                <span className="font-mono text-[10px]">{rule}</span>
                              </StatusBadge>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                }

                const showReasoning = Boolean(expandedTurnIds[turn.id])
                const tEvents = turn.toolEvents ?? []
                return (
                  <div key={turn.id} className="flex justify-start">
                    <div className="max-w-[88%] space-y-2.5 rounded-2xl rounded-tl-sm border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-4 py-3">
                      {(tEvents.length > 0 || turn.activeAgent) && (
                        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] pb-2">
                          {turn.activeAgent && (
                            <span
                              title={
                                turn.handoffs && turn.handoffs.length > 0
                                  ? turn.handoffs
                                      .map((h) => `${h.from_agent} → ${h.to_agent}: ${h.reason}`)
                                      .join('\n')
                                  : `Handled by ${getAgentLabel(turn.activeAgent)}`
                              }
                            >
                              <StatusBadge
                                tone={turn.activeAgent === 'risk_fraud' ? 'amber' : 'teal'}
                                icon={<ShieldCheck className="h-3 w-3" />}
                              >
                                <span className="text-[11px] font-semibold">
                                  {getAgentLabel(turn.activeAgent)}
                                </span>
                              </StatusBadge>
                            </span>
                          )}
                          {tEvents.map((ev, idx) => (
                            <span key={`${ev.tool}-${idx}`} title={`${ev.tool}: ${ev.summary}`}>
                              <StatusBadge
                                tone={
                                  ev.status === 'blocked'
                                    ? 'rose'
                                    : ev.status === 'interrupted'
                                      ? 'amber'
                                      : ev.status === 'skipped'
                                        ? 'zinc'
                                        : 'emerald'
                                }
                                icon={<Wrench className="h-3 w-3" />}
                              >
                                <span className="text-[11px]">{getChatToolLabel(ev.tool)}</span>
                              </StatusBadge>
                            </span>
                          ))}
                        </div>
                      )}

                      {turn.createdTicket && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-[11px] text-[var(--accent-ink)]">
                          <div>
                            <strong>Erasure ticket created:</strong>{' '}
                            <code className="font-mono">{turn.createdTicket.id}</code> (statutory
                            retention review queued)
                          </div>
                          <Link href="/ops" className="font-semibold underline hover:opacity-80">
                            View in Queue
                          </Link>
                        </div>
                      )}

                      {turn.pendingRun && (
                        <div className="space-y-2 rounded-xl border border-amber-500/35 bg-[var(--md-warn-container)] p-3 text-xs text-[var(--md-on-warn-container)]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold">
                              <Lock className="h-3.5 w-3.5" />
                              Needs manager review:{' '}
                              {getPendingToolLabel(turn.pendingRun.pending_action.tool)}
                            </span>
                            <StatusBadge tone="amber">
                              {turn.pendingRun.risk_tier === 'high'
                                ? 'Manager approval'
                                : 'Quick check'}
                            </StatusBadge>
                          </div>
                          <p className="text-[11px] opacity-90">
                            {turn.pendingRun.pending_action.policy_reason}
                          </p>
                          {turn.pendingRun.decision ? (
                            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                              {turn.pendingRun.decision === 'approve' ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-300" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5 text-rose-700 dark:text-rose-300" />
                              )}
                              {turn.pendingRun.decision === 'approve' ? 'Approved' : 'Declined'} by{' '}
                              {turn.pendingRun.decided_by}
                            </div>
                          ) : (
                            <div className="space-y-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={decidingRunId === turn.pendingRun.run_id}
                                  onClick={() =>
                                    handleHitlDecision(turn.id, turn.pendingRun!.run_id, 'approve')
                                  }
                                  className="rounded-full bg-emerald-700 px-3.5 py-1 text-[11px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                                >
                                  {profile.role === 'approver' ? 'Approve' : 'Approve (manager only)'}
                                </button>
                                <button
                                  type="button"
                                  disabled={decidingRunId === turn.pendingRun.run_id}
                                  onClick={() =>
                                    handleHitlDecision(turn.id, turn.pendingRun!.run_id, 'reject')
                                  }
                                  className="rounded-full border border-current/30 px-3.5 py-1 text-[11px] font-semibold transition-opacity hover:opacity-80 disabled:opacity-50"
                                >
                                  Decline
                                </button>
                                <Link
                                  href="/ops"
                                  className="text-[11px] font-semibold underline hover:opacity-80"
                                >
                                  View in Queue
                                </Link>
                              </div>
                              {turn.pendingRun.decision_error && (
                                <p className="text-[11px] font-medium text-rose-800 dark:text-rose-200">
                                  {turn.pendingRun.decision_error}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {turn.content ? (
                        <MarkdownView content={turn.content} />
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          Thinking…
                        </span>
                      )}

                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2">
                        {turn.source && (
                          <StatusBadge tone={turn.source === 'live' ? 'teal' : 'amber'}>
                            {turn.source === 'live' ? 'Live gateway' : 'Demo fallback'}
                          </StatusBadge>
                        )}
                        {turn.latencyMs !== undefined && (
                          <span className="font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                            {(turn.latencyMs / 1000).toFixed(1)} s
                          </span>
                        )}
                        {turn.reasoningContent && (
                          <button
                            type="button"
                            onClick={() => toggleExpand(turn.id)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-ink)] hover:underline"
                          >
                            {showReasoning ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                            {showReasoning ? 'Hide reasoning' : 'Model reasoning'}
                          </button>
                        )}
                      </div>

                      {turn.reasoningContent && showReasoning && (
                        <pre className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                          {turn.reasoningContent}
                        </pre>
                      )}
                    </div>
                  </div>
                )
              })
            )}

            {sending && turns[turns.length - 1]?.role !== 'assistant' && (
              <div className="flex justify-start">
                <div className="inline-flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--md-surface-container-low)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  Running ops tools &amp; streaming reply…
                </div>
              </div>
            )}

            <div ref={endRef} />
          </div>

          {errorMsg && (
            <div className="mx-5 mb-2 rounded-xl border border-rose-500/30 bg-[var(--md-error-container)] px-3.5 py-2 text-xs text-rose-900 dark:text-rose-200">
              {errorMsg}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault()
              sendMessage(input)
            }}
            className="border-t border-[var(--border-subtle)] bg-[var(--md-surface-container-low)]/60 p-3.5"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    sendMessage(input)
                  }
                }}
                placeholder="Ask a multi-turn support question (synthetic PII only)… Enter to send, Shift+Enter for new line."
                className="flex-1 resize-none rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent)]"
              />
              <M3Button type="submit" disabled={sending || !input.trim()} className="shrink-0">
                {sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send
              </M3Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[10px] text-[var(--text-secondary)]">
              <span>
                Threads isolate context and store <strong>redacted</strong> user messages only.
              </span>
              <StatusBadge tone={rehydrate ? 'teal' : 'zinc'}>
                {rehydrate ? 'Rehydrate ON' : 'Tokenized only'}
              </StatusBadge>
            </div>
          </form>
        </div>
      </div>
    </div>
  )
}
