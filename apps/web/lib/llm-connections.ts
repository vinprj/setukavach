export type LlmGatewayProvider = 'mock' | 'sarvam' | 'openrouter' | 'local'

export type LlmPresetId =
  | 'ollama'
  | 'lmstudio'
  | 'vllm'
  | 'openrouter'
  | 'nvidia'
  | 'sarvam'
  | 'custom'

export interface LlmPresetMeta {
  id: LlmPresetId
  label: string
  provider: LlmGatewayProvider
  defaultBaseUrl: string
  defaultModel: string
  modelPlaceholder: string
  requiresApiKey: boolean
  note: string
}

export interface LlmConnection {
  id: string
  tenantId: string
  name: string
  preset: LlmPresetId
  provider: LlmGatewayProvider
  baseUrl: string
  model: string
  hasApiKey: boolean
  lastTestedAt?: string
  lastTestOk?: boolean
  lastModels?: string[]
  createdAt: string
}

export interface LlmConnectionPayload {
  provider: LlmGatewayProvider
  base_url?: string
  model?: string
  api_key?: string
}

export const LLM_PRESETS: LlmPresetMeta[] = [
  {
    id: 'ollama',
    label: 'Ollama',
    provider: 'local',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    modelPlaceholder: 'qwen2.5:7b, llama3.2:3b, gemma3:4b',
    requiresApiKey: false,
    note: 'Local Ollama server. No API key needed. Use host.docker.internal:11434/v1 from Docker.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    provider: 'local',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: '',
    modelPlaceholder: 'Loaded model ID (click Test to discover)',
    requiresApiKey: false,
    note: 'LM Studio local server. Start the OpenAI-compatible server in the Developer tab.',
  },
  {
    id: 'vllm',
    label: 'vLLM / llama.cpp',
    provider: 'local',
    defaultBaseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: '',
    modelPlaceholder: 'Model name served by vLLM or llama-server',
    requiresApiKey: false,
    note: 'Self-hosted OpenAI-compatible inference endpoint (LAN, VPN, or Tailscale).',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openrouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemma-4-26b-a4b-it:free',
    modelPlaceholder: 'google/gemma-4-26b-a4b-it:free',
    requiresApiKey: true,
    note: 'Bring your own OpenRouter API key. Stored in this browser tab only (sessionStorage).',
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    provider: 'local',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    modelPlaceholder: 'Click Test connection to discover models',
    requiresApiKey: true,
    note: 'NVIDIA NIM OpenAI-compatible API. Key stays in this browser tab only (sessionStorage).',
  },
  {
    id: 'sarvam',
    label: 'Sarvam AI',
    provider: 'sarvam',
    defaultBaseUrl: 'https://api.sarvam.ai/v1',
    defaultModel: 'sarvam-105b',
    modelPlaceholder: 'sarvam-105b',
    requiresApiKey: true,
    note: 'Bring your own Sarvam AI key for Indian languages and Hinglish support.',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI',
    provider: 'local',
    defaultBaseUrl: '',
    defaultModel: '',
    modelPlaceholder: 'Model ID',
    requiresApiKey: false,
    note: 'Any OpenAI-compatible /v1/chat/completions endpoint (Together, Groq, LiteLLM, etc.).',
  },
]

const CONNECTIONS_STORAGE_KEY = 'setukavach_llm_connections_v1'
const ACTIVE_CONN_STORAGE_KEY = 'setukavach_active_llm_connection_v1'
const SESSION_KEY_PREFIX = 'setukavach_llm_apikey_v1_'

export function getPresetMeta(id: LlmPresetId): LlmPresetMeta {
  return LLM_PRESETS.find((p) => p.id === id) ?? LLM_PRESETS[0]
}

export function loadLlmConnections(): LlmConnection[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(CONNECTIONS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as LlmConnection[]) : []
  } catch {
    return []
  }
}

export function saveLlmConnections(items: LlmConnection[]): void {
  try {
    // Never accidentally persist raw secrets in localStorage
    localStorage.setItem(CONNECTIONS_STORAGE_KEY, JSON.stringify(items))
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function loadActiveConnectionId(tenantId: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem(`${ACTIVE_CONN_STORAGE_KEY}_${tenantId}`)
    return raw && raw.trim() ? raw.trim() : null
  } catch {
    return null
  }
}

export function saveActiveConnectionId(tenantId: string, connectionId: string | null): void {
  try {
    const key = `${ACTIVE_CONN_STORAGE_KEY}_${tenantId}`
    if (connectionId) {
      localStorage.setItem(key, connectionId)
    } else {
      localStorage.removeItem(key)
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function saveSessionApiKey(connectionId: string, apiKey: string): void {
  if (typeof window === 'undefined') return
  try {
    const key = `${SESSION_KEY_PREFIX}${connectionId}`
    const clean = apiKey.trim()
    if (clean) {
      sessionStorage.setItem(key, clean)
    } else {
      sessionStorage.removeItem(key)
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadSessionApiKey(connectionId: string): string {
  if (typeof window === 'undefined') return ''
  try {
    return sessionStorage.getItem(`${SESSION_KEY_PREFIX}${connectionId}`) ?? ''
  } catch {
    return ''
  }
}

export function clearSessionApiKey(connectionId: string): void {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${connectionId}`)
  } catch {
    // Ignore storage errors
  }
}

export function getActiveConnectionPayload(tenantId: string): {
  connection: LlmConnection
  payload: LlmConnectionPayload
  missingSessionKey: boolean
} | null {
  const activeId = loadActiveConnectionId(tenantId)
  if (!activeId) return null
  const found = loadLlmConnections().find((c) => c.id === activeId && c.tenantId === tenantId)
  if (!found) return null
  const sessionKey = loadSessionApiKey(found.id)
  const preset = getPresetMeta(found.preset)
  return {
    connection: found,
    missingSessionKey: (preset.requiresApiKey || found.hasApiKey) && !sessionKey,
    payload: {
      provider: found.provider,
      base_url: found.baseUrl || undefined,
      model: found.model || undefined,
      api_key: sessionKey || undefined,
    },
  }
}
