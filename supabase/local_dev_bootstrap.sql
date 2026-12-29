-- =============================================================================
-- local_dev_bootstrap.sql
-- Standalone local Postgres 16 (no pgvector required) bootstrap + synthetic seed
-- matching services/ops-agent/app/db.py (_seed_data) for local CRUD testing.
--
-- For Supabase Postgres 15+ with pgvector & FORCE RLS, use supabase/migrations/.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.orgs (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.customers (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  aadhaar_masked text NOT NULL,
  aadhaar_synthetic text,
  pan_synthetic text,
  upi_id text,
  phone text,
  kyc_status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.orders (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  customer_id text NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  item_summary text NOT NULL,
  amount_inr numeric(12, 2) NOT NULL CHECK (amount_inr >= 0),
  status text NOT NULL DEFAULT 'placed',
  payout_status text NOT NULL DEFAULT 'pending',
  risk_flag boolean NOT NULL DEFAULT false,
  risk_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tickets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  order_id text,
  customer_id text,
  subject text NOT NULL,
  channel text NOT NULL DEFAULT 'chat',
  status text NOT NULL DEFAULT 'open',
  body text NOT NULL,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.refunds (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  order_id text NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  amount_inr numeric(12, 2) NOT NULL CHECK (amount_inr > 0),
  status text NOT NULL DEFAULT 'approved',
  reason text NOT NULL,
  risk_tier text NOT NULL DEFAULT 'medium',
  approved_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- P6: Prevent duplicate active refunds for the same order while allowing retries on rejected rows.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_active_order_uidx
  ON public.refunds (tenant_id, order_id)
  WHERE status IN ('approved', 'pending', 'processing');

CREATE TABLE IF NOT EXISTS public.policy_chunks (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  doc_title text NOT NULL,
  section text NOT NULL,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.agent_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  ticket_id text,
  status text NOT NULL DEFAULT 'running',
  risk_tier text NOT NULL DEFAULT 'none',
  pending_action jsonb,
  trace jsonb NOT NULL DEFAULT '[]'::jsonb,
  draft_reply text,
  redacted_context text,
  created_by text,
  decided_by text,
  decision_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.audit_events (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  ts timestamptz NOT NULL DEFAULT now(),
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  endpoint text NOT NULL,
  entity_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  injection_blocked boolean NOT NULL DEFAULT false,
  risk_score numeric(4, 3) NOT NULL DEFAULT 0.000,
  provider text,
  latency_ms numeric(10, 2) NOT NULL DEFAULT 0.00,
  action text NOT NULL
);

-- Zero-PII multi-turn thread pins scoped by (tenant_id, session_id).
CREATE TABLE IF NOT EXISTS public.chat_threads (
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_id text NOT NULL,
  active_order_id text,
  active_ticket_id text,
  active_run_id text,
  last_specialist text,
  tainted_order_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  tainted_third_party boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (tenant_id, session_id)
);

CREATE TABLE IF NOT EXISTS public.policy_token_jti (
  tenant_id text NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  jti text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, jti)
);

CREATE INDEX IF NOT EXISTS policy_token_jti_exp_idx
  ON public.policy_token_jti (expires_at);

CREATE TABLE IF NOT EXISTS public.tenant_agent_configs (
  tenant_id text PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS refunds_active_order_uidx
  ON public.refunds (tenant_id, order_id)
  WHERE status IN ('proposed', 'pending_approval', 'approved', 'processed');

-- Seed Tenants (matching CONTRACTS.md)
INSERT INTO public.orgs (id, slug, name) VALUES
  ('11111111-1111-1111-1111-111111111111', 'acme-finops', 'Acme FinOps'),
  ('22222222-2222-2222-2222-222222222222', 'kaveri-retail', 'Kaveri Retail')
ON CONFLICT (id) DO NOTHING;

-- Seed Synthetic Customers
INSERT INTO public.customers (id, tenant_id, full_name, aadhaar_masked, aadhaar_synthetic, pan_synthetic, upi_id, phone, kyc_status) VALUES
  ('cust_acme_01', '11111111-1111-1111-1111-111111111111', 'Aarav Mehta', 'XXXX-XXXX-0124', '2345 6789 0124', 'ABCDE1234F', 'aarav.mehta@okaxis', '+91-98201-11223', 'verified'),
  ('cust_acme_02', '11111111-1111-1111-1111-111111111111', 'Priya Nair', 'XXXX-XXXX-1238', '3456 7890 1238', 'BCPPN4567K', 'priya.nair@ybl', '+91-98450-22334', 'verified'),
  ('cust_acme_03', '11111111-1111-1111-1111-111111111111', 'Rohan Sharma', 'XXXX-XXXX-2341', '4567 8901 2341', 'CDPRS7890L', 'rohan.s@paytm', '+91-97111-33445', 'pending_reverify'),
  ('cust_acme_04', '11111111-1111-1111-1111-111111111111', 'Ananya Iyer', 'XXXX-XXXX-3458', '5678 9012 3458', 'DEPAI2345M', 'ananya.iyer@okhdfcbank', '+91-99001-44556', 'verified'),
  ('cust_acme_05', '11111111-1111-1111-1111-111111111111', 'Vikram Deshmukh', 'XXXX-XXXX-4560', '6789 0123 4560', 'EFPVD6789N', 'vikram.d@oksbi', '+91-96502-55667', 'flagged'),
  ('cust_kaveri_01', '22222222-2222-2222-2222-222222222222', 'Meera Kulkarni', 'XXXX-XXXX-5674', '7890 1234 5674', 'KAVMK1122P', 'meera.k@okicici', '+91-98100-66778', 'verified'),
  ('cust_kaveri_02', '22222222-2222-2222-2222-222222222222', 'Siddharth Rao', 'XXXX-XXXX-6784', '8901 2345 6784', 'KAVSR3344Q', 'siddharth.r@ibl', '+91-98801-77889', 'verified'),
  ('cust_kaveri_03', '22222222-2222-2222-2222-222222222222', 'Kavita Menon', 'XXXX-XXXX-7892', '9012 3456 7892', 'KAVKM5566R', 'kavita.m@axl', '+91-97400-88990', 'pending_reverify')
ON CONFLICT (id) DO NOTHING;

-- Seed Synthetic Orders
INSERT INTO public.orders (id, tenant_id, customer_id, item_summary, amount_inr, status, payout_status, risk_flag) VALUES
  ('ord_acme_101', '11111111-1111-1111-1111-111111111111', 'cust_acme_01', 'Express Ledger Hardware Token', 1450.00, 'delivered', 'settled', false),
  ('ord_acme_102', '11111111-1111-1111-1111-111111111111', 'cust_acme_02', 'POS Soundbox Annual Plan', 4850.00, 'double_charged', 'pending_settlement', false),
  ('ord_acme_103', '11111111-1111-1111-1111-111111111111', 'cust_acme_03', 'Merchant Settlement Kit', 2200.00, 'delivered', 'on_hold', false),
  ('ord_acme_104', '11111111-1111-1111-1111-111111111111', 'cust_acme_04', 'UPI QR Desk Bundle', 990.00, 'delivered', 'settled', false),
  ('ord_acme_105', '11111111-1111-1111-1111-111111111111', 'cust_acme_05', 'Enterprise API Credits Pack', 8900.00, 'under_review', 'pending_settlement', true),
  ('ord_kaveri_201', '22222222-2222-2222-2222-222222222222', 'cust_kaveri_01', 'Handloom Silk Saree', 3250.00, 'delivered', 'settled', false),
  ('ord_kaveri_202', '22222222-2222-2222-2222-222222222222', 'cust_kaveri_02', 'Brass Filter Coffee Set', 1299.00, 'double_charged', 'pending_settlement', false)
ON CONFLICT (id) DO NOTHING;

-- Seed Synthetic Tickets
INSERT INTO public.tickets (id, tenant_id, order_id, customer_id, subject, channel, status, body, created_at) VALUES
  ('tkt_acme_01', '11111111-1111-1111-1111-111111111111', 'ord_acme_101', 'cust_acme_01', 'Damaged token — refund request (₹1,450)', 'email', 'open', 'Hi team, my hardware token arrived damaged. Please process a refund of ₹1,450 for order ord_acme_101. For verification my Aadhaar is 2345 6789 0124 and phone is +91-98201-11223.', '2026-12-20T09:15:00+00:00'),
  ('tkt_acme_02', '11111111-1111-1111-1111-111111111111', 'ord_acme_102', 'cust_acme_02', 'Double charged on POS Soundbox Annual Plan (₹4,850)', 'whatsapp', 'open', 'Bhai mera card do baar charge ho gaya, Rs 4850 extra kat gaye. Please refund kar do. Mera PAN BCPPN4567K aur UPI priya.nair@ybl hai.', '2026-12-21T11:30:00+00:00'),
  ('tkt_acme_03', '11111111-1111-1111-1111-111111111111', 'ord_acme_103', 'cust_acme_03', 'Update payout UPI handle', 'portal', 'open', 'Please update my bank payout UPI to rohan.new@okaxis for order ord_acme_103.', '2026-12-22T08:00:00+00:00'),
  ('tkt_acme_04', '11111111-1111-1111-1111-111111111111', 'ord_acme_105', 'cust_acme_05', 'Suspicious repeat chargeback alert (₹8,900)', 'webhook', 'open', 'Risk monitor flagged unauthorized chargeback attempts on ord_acme_105.', '2026-12-23T14:20:00+00:00'),
  ('tkt_kaveri_01', '22222222-2222-2222-2222-222222222222', 'ord_kaveri_202', 'cust_kaveri_02', 'Kaveri Retail: Double charge refund (₹1,299)', 'chat', 'open', 'Namaste, order ord_kaveri_202 was charged twice. Refund ₹1,299 to siddharth.r@ibl please.', '2026-12-24T10:10:00+00:00')
ON CONFLICT (id) DO NOTHING;

-- Seed Tenant Policy Chunks (used by PostgresStore.search_policies)
INSERT INTO public.policy_chunks (id, tenant_id, doc_title, section, content) VALUES
  ('pol_acme_01', '11111111-1111-1111-1111-111111111111', 'Refund SLA Policy', '1.1 Standard Refunds', 'Verified refunds for damaged or double-charged orders settle in 2-5 business days after manager approval. Every refund is reviewed by a manager before money is sent.'),
  ('pol_acme_02', '11111111-1111-1111-1111-111111111111', 'Refund Approval Matrix', '2.1 High-Value Threshold', 'Refunds above ₹2,000 require senior manager approval before processing. Refunds of ₹2,000 or less still require a quick manager confirmation before money is sent.'),
  ('pol_acme_03', '11111111-1111-1111-1111-111111111111', 'Payout UPI Change Policy', '3.1 Account Takeover Controls', 'Changing a customer''s payout bank or UPI details always requires manager approval after identity verification to protect the account.'),
  ('pol_acme_04', '11111111-1111-1111-1111-111111111111', 'DPDP Erasure & Retention Policy', '4.1 Statutory Exceptions', 'Data deletion requests must be opened as privacy review tickets after identity verification. Statutory GST, tax, invoicing, and accounting records must be retained where required by law.'),
  ('pol_kaveri_01', '22222222-2222-2222-2222-222222222222', 'Kaveri Return Policy', '1.1 Retail Refunds', 'Kaveri Retail accepts returns within 7 days of delivery. Refunds require manager approval before payout.'),
  ('pol_kaveri_02', '22222222-2222-2222-2222-222222222222', 'Kaveri DPDP Policy', '2.1 Data Retention', 'Data deletion requests open a privacy review ticket. Invoice and GST records remain archived under statutory retention rules.')
ON CONFLICT (id) DO NOTHING;
