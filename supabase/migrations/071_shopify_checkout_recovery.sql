-- ============================================================
-- 071 — Shopify connection + abandoned-checkout recovery
--
-- Adds four tenant tables, all keyed on account_id like every other
-- table since 017:
--
--   shopify_stores                one row per connected shop (a shop can
--                                 belong to exactly one account)
--   checkout_recovery_settings    one row per account: on/off, consent
--                                 rule, and the follow-up sequence
--   abandoned_checkouts           one row per checkout, from Shopify
--                                 webhooks or POST /api/v1/checkouts
--   checkout_recovery_attempts    one row per follow-up we tried to send
--
-- Write model: members READ through RLS; every write except the
-- settings row goes through the service-role client in server routes
-- (Shopify webhooks, the recovery cron, the public API), so the
-- authenticated role gets no INSERT/UPDATE/DELETE on those tables.
-- The Shopify access token is encrypted by the app (AES-256-GCM, same
-- key as whatsapp_config) and is not even SELECTable by members.
-- ============================================================

-- ------------------------------------------------------------
-- shopify_stores
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shopify_stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  shop_domain TEXT NOT NULL,
  shop_name TEXT,
  currency TEXT,
  access_token TEXT,
  scopes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'uninstalled')),
  installed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  installed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  uninstalled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shopify_stores_domain_format CHECK (shop_domain ~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$')
);

-- A shop is connected to one CRM account at a time. Reinstalling from a
-- different account is refused by the callback route, not silently moved.
CREATE UNIQUE INDEX IF NOT EXISTS shopify_stores_shop_domain_key ON shopify_stores (shop_domain);
CREATE INDEX IF NOT EXISTS shopify_stores_account_idx ON shopify_stores (account_id);

DROP TRIGGER IF EXISTS set_updated_at ON shopify_stores;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON shopify_stores
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE shopify_stores ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS shopify_stores_select ON shopify_stores;
CREATE POLICY shopify_stores_select ON shopify_stores FOR SELECT
  USING (is_account_member(account_id));

REVOKE ALL ON shopify_stores FROM anon, authenticated;
GRANT SELECT (id, account_id, shop_domain, shop_name, currency, scopes, status,
              installed_at, uninstalled_at, created_at, updated_at)
  ON shopify_stores TO authenticated;
GRANT ALL ON shopify_stores TO service_role;

-- ------------------------------------------------------------
-- checkout_recovery_settings
--
-- steps is an ordered JSON array, each element:
--   { "delay_minutes": 60,            -- after abandonment, cumulative
--     "template_name": "cart_reminder",
--     "language": "en_US",
--     "params": ["{{first_name}}", "{{checkout_url}}"] }
-- Shape is validated in the app (src/lib/recovery/settings.ts); the DB
-- only insists it is an array so a bad write can't break the cron.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS checkout_recovery_settings (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  require_marketing_consent BOOLEAN NOT NULL DEFAULT TRUE,
  min_cart_value NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (min_cart_value >= 0),
  default_country_code TEXT CHECK (default_country_code IS NULL OR default_country_code ~ '^[0-9]{1,4}$'),
  steps JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps) = 'array'),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS set_updated_at ON checkout_recovery_settings;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON checkout_recovery_settings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE checkout_recovery_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_recovery_settings_select ON checkout_recovery_settings;
CREATE POLICY checkout_recovery_settings_select ON checkout_recovery_settings FOR SELECT
  USING (is_account_member(account_id));

-- Settings-class: admin+ writes (same bar as api_keys / whatsapp config).
DROP POLICY IF EXISTS checkout_recovery_settings_insert ON checkout_recovery_settings;
CREATE POLICY checkout_recovery_settings_insert ON checkout_recovery_settings FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS checkout_recovery_settings_update ON checkout_recovery_settings;
CREATE POLICY checkout_recovery_settings_update ON checkout_recovery_settings FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

REVOKE ALL ON checkout_recovery_settings FROM anon;
REVOKE DELETE ON checkout_recovery_settings FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON checkout_recovery_settings TO authenticated;
GRANT ALL ON checkout_recovery_settings TO service_role;

-- ------------------------------------------------------------
-- abandoned_checkouts
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS abandoned_checkouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  store_id UUID REFERENCES shopify_stores(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('shopify', 'api')),
  -- Shopify checkout token (stable across updates), or the integrator's
  -- own id for source = 'api'.
  external_id TEXT NOT NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  customer_name TEXT,
  first_name TEXT,
  email TEXT,
  phone TEXT,
  marketing_consent BOOLEAN NOT NULL DEFAULT FALSE,
  currency TEXT,
  total_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  line_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  recovery_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending',     -- waiting for the first follow-up
    'contacted',   -- at least one follow-up sent, more may follow
    'recovered',   -- an order was placed for this checkout
    'exhausted',   -- every step sent, no order
    'skipped'      -- never eligible (no phone, no consent, below minimum…)
  )),
  skip_reason TEXT,
  next_step_index INTEGER NOT NULL DEFAULT 0 CHECK (next_step_index >= 0),
  next_run_at TIMESTAMPTZ,
  lease_until TIMESTAMPTZ,
  messages_sent INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  abandoned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  recovered_at TIMESTAMPTZ,
  recovered_order_id TEXT,
  recovered_amount NUMERIC(12, 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT abandoned_checkouts_external_key UNIQUE (account_id, source, external_id)
);

CREATE INDEX IF NOT EXISTS abandoned_checkouts_account_created_idx
  ON abandoned_checkouts (account_id, created_at DESC);
-- The cron's hot path: only live rows carry a next_run_at.
CREATE INDEX IF NOT EXISTS abandoned_checkouts_due_idx
  ON abandoned_checkouts (next_run_at)
  WHERE status IN ('pending', 'contacted') AND next_run_at IS NOT NULL;

DROP TRIGGER IF EXISTS set_updated_at ON abandoned_checkouts;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON abandoned_checkouts
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE abandoned_checkouts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS abandoned_checkouts_select ON abandoned_checkouts;
CREATE POLICY abandoned_checkouts_select ON abandoned_checkouts FOR SELECT
  USING (is_account_member(account_id));

REVOKE ALL ON abandoned_checkouts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON abandoned_checkouts FROM authenticated;
GRANT SELECT ON abandoned_checkouts TO authenticated;
GRANT ALL ON abandoned_checkouts TO service_role;

-- ------------------------------------------------------------
-- checkout_recovery_attempts
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS checkout_recovery_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  checkout_id UUID NOT NULL REFERENCES abandoned_checkouts(id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  template_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
  whatsapp_message_id TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS checkout_recovery_attempts_checkout_idx
  ON checkout_recovery_attempts (checkout_id, created_at);

ALTER TABLE checkout_recovery_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_recovery_attempts_select ON checkout_recovery_attempts;
CREATE POLICY checkout_recovery_attempts_select ON checkout_recovery_attempts FOR SELECT
  USING (is_account_member(account_id));

REVOKE ALL ON checkout_recovery_attempts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON checkout_recovery_attempts FROM authenticated;
GRANT SELECT ON checkout_recovery_attempts TO authenticated;
GRANT ALL ON checkout_recovery_attempts TO service_role;

-- ------------------------------------------------------------
-- claim_due_checkouts — lease due rows for one cron pass.
--
-- FOR UPDATE SKIP LOCKED + a lease column means overlapping cron
-- invocations never pick the same checkout, and a pass that dies
-- mid-send releases its rows when the lease lapses (5 minutes).
-- service_role only: it crosses tenants by design.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_due_checkouts(p_limit INTEGER DEFAULT 50)
RETURNS SETOF abandoned_checkouts
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE abandoned_checkouts ac
     SET lease_until = NOW() + INTERVAL '5 minutes'
   WHERE ac.id IN (
     SELECT id
       FROM abandoned_checkouts
      WHERE status IN ('pending', 'contacted')
        AND next_run_at IS NOT NULL
        AND next_run_at <= NOW()
        AND (lease_until IS NULL OR lease_until < NOW())
      ORDER BY next_run_at
      LIMIT GREATEST(1, LEAST(p_limit, 500))
      FOR UPDATE SKIP LOCKED
   )
  RETURNING ac.*;
$$;

ALTER FUNCTION public.claim_due_checkouts(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_due_checkouts(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_checkouts(INTEGER) TO service_role;

-- ------------------------------------------------------------
-- checkout_recovery_stats — dashboard tiles for the caller's account.
-- SECURITY INVOKER: RLS scopes it, so a member only ever sums their
-- own account's rows whatever p_account_id they pass.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.checkout_recovery_stats(
  p_account_id UUID,
  p_since TIMESTAMPTZ DEFAULT NOW() - INTERVAL '30 days'
) RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'total',            COUNT(*),
    'pending',          COUNT(*) FILTER (WHERE status = 'pending'),
    'contacted',        COUNT(*) FILTER (WHERE status = 'contacted'),
    'recovered',        COUNT(*) FILTER (WHERE status = 'recovered'),
    'recovered_after_message', COUNT(*) FILTER (WHERE status = 'recovered' AND messages_sent > 0),
    'exhausted',        COUNT(*) FILTER (WHERE status = 'exhausted'),
    'skipped',          COUNT(*) FILTER (WHERE status = 'skipped'),
    'messaged',         COUNT(*) FILTER (WHERE messages_sent > 0),
    'abandoned_value',  COALESCE(SUM(total_price), 0),
    'recovered_value',  COALESCE(SUM(recovered_amount) FILTER (WHERE status = 'recovered' AND messages_sent > 0), 0)
  )
  FROM abandoned_checkouts
  WHERE account_id = p_account_id
    AND created_at >= p_since;
$$;

REVOKE ALL ON FUNCTION public.checkout_recovery_stats(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkout_recovery_stats(UUID, TIMESTAMPTZ) TO authenticated, service_role;
