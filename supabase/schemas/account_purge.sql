-- Only the internal purge handler needs access to auth.users. Return at most
-- two matches so it can reject ambiguous addresses without choosing an account.
CREATE OR REPLACE FUNCTION public.find_purge_user_by_email(p_email text)
RETURNS TABLE (id uuid, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id, u.email::text
  FROM auth.users AS u
  WHERE lower(btrim(u.email)) = lower(nullif(btrim(p_email), ''))
  LIMIT 2
$$;

REVOKE ALL ON FUNCTION public.find_purge_user_by_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_purge_user_by_email(text) TO service_role;
