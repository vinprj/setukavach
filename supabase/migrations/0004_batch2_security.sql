-- =============================================================================
-- 0004_batch2_security.sql
-- Batch 2 security hardening schema additions & RLS GUC lockdown:
--   - B2-6: Persistent single-use approval token JTI table (policy_token_jti)
--   - B2-7: Versioned tenant_agent_configs table with approver-only write RLS
--   - Missing VPS parity: chat_threads (with expires_at) & refunds_active_order_uidx
--   - B2-8: Restrict app.tenant_id / app.user_role GUC fallback away from anon/authenticated
-- =============================================================================

-- -----------------------------------------------------------------------------
-- B2-6: Persistent single-use approval token JTI ledger
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.policy_token_jti (
  tenant_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  jti text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, jti)
);

CREATE INDEX IF NOT EXISTS policy_token_jti_exp_idx
  ON public.policy_token_jti (expires_at);

ALTER TABLE public.policy_token_jti ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_token_jti FORCE ROW LEVEL SECURITY;

-- Restrict JTI ledger strictly to server/service roles; never expose to anon/authenticated JWTs.
DROP POLICY IF EXISTS policy_token_jti_deny_clients ON public.policy_token_jti;
CREATE POLICY policy_token_jti_deny_clients
  ON public.policy_token_jti
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- -----------------------------------------------------------------------------
-- B2-7: Per-tenant agent configuration overrides (approver-only writes)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_agent_configs (
  tenant_id uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.tenant_agent_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_agent_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_agent_configs_select ON public.tenant_agent_configs;
CREATE POLICY tenant_agent_configs_select
  ON public.tenant_agent_configs
  FOR SELECT
  USING (public.auth_has_role(tenant_id, 'agent'));

DROP POLICY IF EXISTS tenant_agent_configs_insert ON public.tenant_agent_configs;
CREATE POLICY tenant_agent_configs_insert
  ON public.tenant_agent_configs
  FOR INSERT
  WITH CHECK (public.auth_has_role(tenant_id, 'approver'));

DROP POLICY IF EXISTS tenant_agent_configs_update ON public.tenant_agent_configs;
CREATE POLICY tenant_agent_configs_update
  ON public.tenant_agent_configs
  FOR UPDATE
  USING (public.auth_has_role(tenant_id, 'approver'))
  WITH CHECK (public.auth_has_role(tenant_id, 'approver'));

DROP POLICY IF EXISTS tenant_agent_configs_delete ON public.tenant_agent_configs;
CREATE POLICY tenant_agent_configs_delete
  ON public.tenant_agent_configs
  FOR DELETE
  USING (public.auth_has_role(tenant_id, 'approver'));

-- -----------------------------------------------------------------------------
-- VPS parity: Zero-PII multi-turn thread pins (chat_threads) + TTL
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_threads (
  tenant_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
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

CREATE INDEX IF NOT EXISTS chat_threads_expires_at_idx
  ON public.chat_threads (expires_at);

ALTER TABLE public.chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_threads FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS chat_threads_select ON public.chat_threads;
CREATE POLICY chat_threads_select
  ON public.chat_threads
  FOR SELECT
  USING (public.auth_has_role(tenant_id, 'agent'));

DROP POLICY IF EXISTS chat_threads_insert ON public.chat_threads;
CREATE POLICY chat_threads_insert
  ON public.chat_threads
  FOR INSERT
  WITH CHECK (public.auth_has_role(tenant_id, 'agent'));

DROP POLICY IF EXISTS chat_threads_update ON public.chat_threads;
CREATE POLICY chat_threads_update
  ON public.chat_threads
  FOR UPDATE
  USING (public.auth_has_role(tenant_id, 'agent'))
  WITH CHECK (public.auth_has_role(tenant_id, 'agent'));

DROP POLICY IF EXISTS chat_threads_delete ON public.chat_threads;
CREATE POLICY chat_threads_delete
  ON public.chat_threads
  FOR DELETE
  USING (public.auth_has_role(tenant_id, 'agent'));

-- -----------------------------------------------------------------------------
-- Batch 1 parity: Prevent duplicate active refunds per (tenant_id, order_id)
-- -----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS refunds_active_order_uidx
  ON public.refunds (tenant_id, order_id)
  WHERE status IN ('proposed', 'pending_approval', 'approved', 'processed');

-- -----------------------------------------------------------------------------
-- B2-8: Restrict app.tenant_id / app.user_role GUC fallback to non-client roles
-- PostgREST sets session role to 'anon' or 'authenticated'; neither may ever
-- widen access through transaction-local GUCs even if auth.uid() is NULL.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auth_tenant_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  -- Primary path: authenticated Supabase JWT user via memberships table.
  SELECT m.tenant_id
  FROM public.memberships AS m
  WHERE auth.uid() IS NOT NULL
    AND m.user_id = auth.uid()

  UNION

  -- Controlled transaction-local fallback (privileged pooled backend / SQL tests ONLY).
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
  WHERE auth.uid() IS NULL
    AND COALESCE(current_setting('role', true), current_user) NOT IN ('anon', 'authenticated')
    AND NULLIF(current_setting('app.tenant_id', true), '') IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.auth_has_role(
  p_tenant_id uuid,
  p_role text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_local_tenant text;
  v_local_role text;
BEGIN
  IF p_tenant_id IS NULL OR p_role NOT IN ('agent', 'approver') THEN
    RETURN false;
  END IF;

  v_uid := auth.uid();

  IF v_uid IS NOT NULL THEN
    IF p_role = 'approver' THEN
      RETURN EXISTS (
        SELECT 1
        FROM public.memberships AS m
        WHERE m.user_id = v_uid
          AND m.tenant_id = p_tenant_id
          AND m.role = 'approver'
      );
    ELSE
      RETURN EXISTS (
        SELECT 1
        FROM public.memberships AS m
        WHERE m.user_id = v_uid
          AND m.tenant_id = p_tenant_id
          AND m.role IN ('agent', 'approver')
      );
    END IF;
  END IF;

  -- Never permit GUC fallback for Supabase API client roles.
  IF COALESCE(current_setting('role', true), current_user) IN ('anon', 'authenticated') THEN
    RETURN false;
  END IF;

  -- Controlled transaction-local fallback (privileged pooled backend / SQL tests ONLY).
  v_local_tenant := NULLIF(current_setting('app.tenant_id', true), '');
  v_local_role := NULLIF(current_setting('app.user_role', true), '');

  IF v_local_tenant IS NULL OR v_local_role IS NULL THEN
    RETURN false;
  END IF;

  IF v_local_tenant::uuid <> p_tenant_id THEN
    RETURN false;
  END IF;

  IF p_role = 'approver' THEN
    RETURN v_local_role = 'approver';
  END IF;

  RETURN v_local_role IN ('agent', 'approver');
END;
$$;
