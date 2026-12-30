export interface TourStep {
  id: string
  target?: string
  eyebrow: string
  title: string
  body: string
  pipeline?: string[]
  hint?: string
}

export const CONSOLE_TOUR_STORAGE_KEY = 'setukavach_console_tour_done_v1'
export const SANDBOX_TOUR_STORAGE_KEY = 'setukavach_sandbox_tour_done_v1'

export const CONSOLE_TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    eyebrow: 'Inner workings',
    title: 'How SetuKavach protects every AI turn',
    body: 'Every support message passes through a deterministic privacy & policy boundary before any LLM or payment tool is touched.',
    pipeline: [
      'Customer message',
      'Indian PII redact + AES-256-GCM vault',
      'EN + Hinglish injection shield',
      'LLM (tokens only)',
      'HITL manager gate',
      'Rehydrate reply',
    ],
    hint: 'You are viewing the isolated 1-click demo workspace with 100% synthetic data.',
  },
  {
    id: 'sidebar',
    target: 'sidebar',
    eyebrow: 'Navigation',
    title: 'Where everything lives',
    body: 'Jump between Kavach Command (ticket triage), Privacy Sandbox (live redaction tester), Setu Chat (multi-turn safe assistant), Compare Models, Rules & Policies, Safety Checks, and Activity Log.',
    hint: 'Use the top-left panel button anytime to collapse into a compact icon rail.',
  },
  {
    id: 'switcher',
    target: 'demo-switcher',
    eyebrow: 'Multi-tenant & RBAC',
    title: 'Test company isolation & approval roles',
    body: 'Switch between Acme FinOps and Kaveri Retail to verify strict tenant isolation (zero cross-company leaks). Toggle Agent vs. Manager to see how high-risk actions pause until an approver signs off.',
    hint: 'In live Supabase mode, tenant & role come strictly from verified JWTs and Postgres memberships.',
  },
  {
    id: 'workspace',
    target: 'main-content',
    eyebrow: 'Live workflow',
    title: 'Analyze tickets & watch approvals pause',
    body: 'Pick any ticket in Kavach Command to trace specialist handoffs, policy checks, and single-use HMAC approval tokens. Refunds above the limit, UPI changes, and fraud flags never execute automatically.',
  },
  {
    id: 'exit',
    target: 'exit-btn',
    eyebrow: 'Boundary',
    title: 'Demo sandbox vs. live Supabase mode',
    body: 'Click Exit anytime to return home or sign in with a magic link. Authenticated sessions connect over verified JWTs with forced Postgres Row-Level Security and isolated edge routes.',
    hint: 'Tip: click “Tour” in the header anytime to replay this walkthrough.',
  },
]

export const SANDBOX_TOUR_STEPS: TourStep[] = [
  {
    id: 'sb-welcome',
    eyebrow: 'Public sandbox',
    title: 'Inspect the privacy pipeline live',
    body: 'Test how SetuKavach strips structured Indian identifiers and checks for prompt-injection attacks before anything reaches an AI model — using synthetic data only.',
    pipeline: [
      'Normalize Hinglish / OCR',
      'Regex + Verhoeff checksum',
      'AES-256-GCM vault (300s TTL)',
      'Injection scorer',
      'Tokenized diff',
    ],
  },
  {
    id: 'sb-samples',
    target: 'sandbox-samples',
    eyebrow: 'Step 1 · Examples',
    title: 'Load realistic Hinglish & attack cases',
    body: 'Click any chip to compare a Hinglish Aadhaar + UPI refund request, an obfuscated OCR slip, an indirect prompt injection, or a Name & Address coverage check.',
  },
  {
    id: 'sb-input',
    target: 'sandbox-input',
    eyebrow: 'Step 2 · Input',
    title: 'Synthetic text only (uploads disabled)',
    body: 'Edit or paste fictional support messages in English or Hinglish. Real receipt/ID uploads are intentionally disabled on the public demo so visitors never share personal documents.',
  },
  {
    id: 'sb-actions',
    target: 'sandbox-actions',
    eyebrow: 'Step 3 · Run pipeline',
    title: 'Scan first, or preview a safe AI reply',
    body: '“Check & hide private info” runs redaction + injection detection immediately. “Preview AI reply” sends only vault placeholders (e.g. [PII_AADHAAR_…]) to the model — never raw detected values.',
  },
  {
    id: 'sb-rehydrate',
    target: 'sandbox-rehydrate',
    eyebrow: 'Step 4 · Rehydration',
    title: 'Control whether values are restored locally',
    body: 'When toggled on (X-Rehydrate: true), detected placeholders in the model’s reply are restored only on your response boundary using tenant-scoped vault keys.',
  },
  {
    id: 'sb-coverage',
    target: 'sandbox-coverage',
    eyebrow: 'Step 5 · Honest limits',
    title: 'Know what is — and isn’t — detected yet',
    body: 'Structured IDs (Aadhaar, PAN, UPI, +91 phones) are redacted deterministically. Free-form names, postal addresses, and personal emails are called out clearly as not guaranteed yet without optional NER.',
    hint: 'Click “Take tour” above anytime to replay.',
  },
]
