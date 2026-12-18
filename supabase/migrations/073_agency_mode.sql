-- ============================================================
-- 073 — Agency mode
--
-- The operator (the agency) onboards every client; nobody can create
-- an account on their own. Three pieces:
--
-- 1. platform_provisioned_emails — emails the operator console has
--    cleared to sign up (each becomes the owner of a new client
--    account). Service-role only.
--
-- 2. enforce_invite_only_signup — BEFORE INSERT on auth.users. A new
--    auth user is allowed only when
--      * its email was provisioned by the operator, or
--      * it carries the hash of a live team invitation
--        (raw_user_meta_data.invite_token_hash — the signup page sends
--        it, and only someone holding the invite link can compute it),
--      * or the insert is made directly by a database superuser
--        (migrations, CI fixtures, manual SQL).
--    Everything else, including Supabase's own "Add user" button,
--    is refused. Enforced here rather than in the UI because signup
--    is a public Supabase Auth endpoint anyone can call.
--
-- 3. shopify_app_credentials — each client store is connected through
--    its own custom-distribution Shopify app (no app review, level 2
--    customer data granted immediately). The operator records that
--    app's client id and (encrypted) secret per shop. Service-role
--    only: client members never see the secret.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.platform_provisioned_emails (
  email TEXT PRIMARY KEY CHECK (email = lower(email) AND position('@' in email) > 1),
  account_name TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  used_at TIMESTAMPTZ
);

ALTER TABLE public.platform_provisioned_emails ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_provisioned_emails FROM anon, authenticated;
GRANT ALL ON public.platform_provisioned_emails TO service_role;

-- Definer helper: the trigger runs as whichever role inserts into
-- auth.users (supabase_auth_admin for GoTrue), which has no grants on
-- public tables.
CREATE OR REPLACE FUNCTION public.signup_allowed(p_email TEXT, p_invite_hash TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_email IS NOT NULL THEN
    UPDATE platform_provisioned_emails
       SET used_at = COALESCE(used_at, NOW())
     WHERE email = lower(p_email);
    IF FOUND THEN
      RETURN TRUE;
    END IF;
  END IF;

  IF p_invite_hash IS NOT NULL AND p_invite_hash ~ '^[0-9a-f]{64}$' THEN
    RETURN EXISTS (
      SELECT 1 FROM account_invitations
       WHERE token_hash = p_invite_hash
         AND accepted_at IS NULL
         AND expires_at > NOW()
    );
  END IF;

  RETURN FALSE;
END;
$$;

ALTER FUNCTION public.signup_allowed(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.signup_allowed(TEXT, TEXT) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    GRANT EXECUTE ON FUNCTION public.signup_allowed(TEXT, TEXT) TO supabase_auth_admin;
  END IF;
END $$;

-- SECURITY INVOKER on purpose: current_user must be the inserting
-- role, so a superuser's direct insert can be told apart from GoTrue.
-- Fails closed: any role other than the two superusers is checked.
CREATE OR REPLACE FUNCTION public.enforce_invite_only_signup()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF public.signup_allowed(NEW.email, NEW.raw_user_meta_data ->> 'invite_token_hash') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Sign up is by invitation only'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS enforce_invite_only_signup ON auth.users;
CREATE TRIGGER enforce_invite_only_signup
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.enforce_invite_only_signup();

CREATE TABLE IF NOT EXISTS public.shopify_app_credentials (
  shop_domain TEXT PRIMARY KEY
    CHECK (shop_domain ~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$'),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL CHECK (length(client_id) BETWEEN 1 AND 255),
  client_secret TEXT NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shopify_app_credentials_account
  ON public.shopify_app_credentials(account_id);

ALTER TABLE public.shopify_app_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shopify_app_credentials FROM anon, authenticated;
GRANT ALL ON public.shopify_app_credentials TO service_role;

-- redeem_invitation: 072's body plus shopify_app_credentials, so a
-- client owner accepting a team invite can't silently drop the
-- Shopify app the operator configured for them.
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM shopify_stores WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM checkout_recovery_settings WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM abandoned_checkouts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM checkout_recovery_attempts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM shopify_app_credentials WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
