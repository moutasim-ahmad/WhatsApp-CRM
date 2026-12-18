-- ============================================================
-- 074 — Signup mode
--
-- Clients get a CRM login either from the operator ("contact us")
-- or by signing up on the website, so self-service signup is open by
-- default. The operator can close it (invite_only) without a deploy:
--
--   UPDATE platform_settings SET signup_mode = 'invite_only';
--
-- In invite_only mode 073's rules apply: operator-provisioned emails
-- and holders of a live team invite only. Team invites and
-- provisioned emails work in both modes.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  signup_mode TEXT NOT NULL DEFAULT 'open' CHECK (signup_mode IN ('open', 'invite_only')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.platform_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_settings FROM anon, authenticated;
GRANT ALL ON public.platform_settings TO service_role;

-- Public read of the one value the signup page needs to render.
CREATE OR REPLACE FUNCTION public.signup_mode()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((SELECT signup_mode FROM platform_settings WHERE id), 'invite_only');
$$;

ALTER FUNCTION public.signup_mode() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.signup_mode() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.signup_mode() TO anon, authenticated, service_role;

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

  IF p_invite_hash IS NOT NULL AND p_invite_hash ~ '^[0-9a-f]{64}$'
     AND EXISTS (
       SELECT 1 FROM account_invitations
        WHERE token_hash = p_invite_hash
          AND accepted_at IS NULL
          AND expires_at > NOW()
     ) THEN
    RETURN TRUE;
  END IF;

  -- A missing settings row reads as invite_only: fail closed.
  RETURN public.signup_mode() = 'open';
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
