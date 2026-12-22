BEGIN;

CREATE OR REPLACE FUNCTION public.find_purge_user_by_email(p_email text)
 RETURNS TABLE(id uuid, email text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT u.id, u.email::text
  FROM auth.users AS u
  WHERE lower(btrim(u.email)) = lower(nullif(btrim(p_email), ''))
  LIMIT 2
$function$
;

REVOKE ALL ON FUNCTION public.find_purge_user_by_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_purge_user_by_email(text) TO service_role;

COMMIT;
