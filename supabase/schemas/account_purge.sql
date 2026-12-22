-- Only the internal purge handler needs access to auth.users. Return at most
-- two matches so it can reject ambiguous addresses without choosing an account.
CREATE OR REPLACE FUNCTION public.find_purge_user_by_email(p_email text)
RETURNS TABLE (id uuid, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Match JavaScript String.trim(), including tabs, line breaks and Unicode spaces.
  WITH trim_chars AS (
    SELECT U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF' AS chars
  )
  SELECT u.id, u.email::text
  FROM auth.users AS u CROSS JOIN trim_chars
  WHERE lower(btrim(u.email, chars)) = lower(nullif(btrim(p_email, chars), ''))
  LIMIT 2
$$;

REVOKE ALL ON FUNCTION public.find_purge_user_by_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_purge_user_by_email(text) TO service_role;
