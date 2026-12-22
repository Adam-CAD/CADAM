-- Run with psql on a local migrated Supabase database. All fixtures roll back.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.expect(value boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF value IS DISTINCT FROM true THEN RAISE EXCEPTION 'Failed: %', label; END IF;
END $$;

CREATE TEMP TABLE fixture AS SELECT gen_random_uuid() AS owner, gen_random_uuid() AS other,
    gen_random_uuid() AS chat, gen_random_uuid() AS other_chat, gen_random_uuid() AS mesh;
GRANT SELECT ON fixture TO anon, authenticated, service_role;
INSERT INTO auth.users (id,email) SELECT owner, 'owner@example.invalid' FROM fixture
    UNION ALL SELECT other, 'other@example.invalid' FROM fixture;
INSERT INTO auth.users (id,email) VALUES
    (gen_random_uuid(), E'\tPadded@example.invalid\n'),
    (gen_random_uuid(), 'duplicate@example.invalid'),
    (gen_random_uuid(), ' DUPLICATE@example.invalid '),
    (gen_random_uuid(), 'Duplicate@example.invalid');
INSERT INTO public.conversations (id,user_id,title,privacy) SELECT chat, owner, 'Example', 'public' FROM fixture;
INSERT INTO public.conversations (id,user_id,title,privacy) SELECT other_chat, other, 'Second example', 'private' FROM fixture;
INSERT INTO public.messages (conversation_id,role,parts)
    SELECT chat, 'user', '[{"type":"text","text":"Synthetic fixture"}]' FROM fixture;
SELECT pg_temp.expect(EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'temp-multiview' AND NOT public), 'temporary bucket is private');
SELECT pg_temp.expect((SELECT count(*) FROM pg_policies WHERE tablename IN ('conversations','messages')
    AND policyname = 'Direct reads require ownership' AND permissive = 'RESTRICTIVE') = 2, 'older permissive rules cannot broaden direct reads');

SET LOCAL ROLE service_role;
SELECT pg_temp.expect((SELECT count(*) = 1 AND bool_and(id = fixture.owner AND email = 'owner@example.invalid')
    FROM public.find_purge_user_by_email('  OWNER@example.invalid ') CROSS JOIN fixture),
    'purge lookup returns only the normalized exact match');
SELECT pg_temp.expect((SELECT count(*) = 1 AND bool_and(email = E'\tPadded@example.invalid\n')
    FROM public.find_purge_user_by_email(U&'\00A0padded@example.invalid\FEFF')),
    'purge lookup trims the same whitespace as the handler and preserves the stored address');
SELECT pg_temp.expect(NOT EXISTS (SELECT 1 FROM public.find_purge_user_by_email('own_r@example.invalid')),
    'purge lookup treats wildcard characters literally');
SELECT pg_temp.expect((SELECT count(*) = 2 FROM public.find_purge_user_by_email('duplicate@example.invalid')),
    'purge lookup exposes ambiguity and stops at two matches');
INSERT INTO public.images(user_id,conversation_id) SELECT owner, chat FROM fixture;
SELECT pg_temp.expect((SELECT count(*) FROM pg_constraint
    WHERE contype='f' AND conname IN ('images_conversation_id_fkey', 'meshes_conversation_id_fkey',
    'previews_conversation_id_fkey', 'previews_mesh_id_fkey') AND cardinality(conkey) > 1
    AND connamespace='public'::regnamespace) = 4, 'ownership keys enforced for service writes');
RESET ROLE;

SET LOCAL ROLE anon;
SELECT pg_temp.expect(NOT has_function_privilege('public.find_purge_user_by_email(text)', 'EXECUTE'),
    'anonymous users cannot run purge lookups');
SELECT pg_temp.expect(NOT EXISTS (SELECT 1 FROM public.conversations c, fixture f WHERE c.id = f.chat)
    AND NOT EXISTS (SELECT 1 FROM public.messages m, fixture f WHERE m.conversation_id = f.chat)
    AND NOT EXISTS (SELECT 1 FROM public.images i, fixture f WHERE i.conversation_id = f.chat),
    'anonymous reads exclude public conversations, messages and images');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', other::text, true) FROM fixture;
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect(NOT has_function_privilege('public.find_purge_user_by_email(text)', 'EXECUTE'),
    'signed-in users cannot run purge lookups');
SELECT pg_temp.expect(NOT EXISTS (SELECT 1 FROM public.conversations c, fixture f WHERE c.id = f.chat)
    AND NOT EXISTS (SELECT 1 FROM public.messages m, fixture f WHERE m.conversation_id = f.chat)
    AND NOT EXISTS (SELECT 1 FROM public.images i, fixture f WHERE i.conversation_id = f.chat),
    'another account cannot list public chats or their contents');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', owner::text, true) FROM fixture;
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect((SELECT count(*) FROM public.conversations c, fixture f WHERE c.id IN (f.chat, f.other_chat)) = 1,
    'owner history scoped to own conversation');
SELECT pg_temp.expect((SELECT count(*) FROM public.messages m, fixture f WHERE m.conversation_id = f.chat) = 1, 'owner reads messages');
INSERT INTO public.images(user_id,conversation_id) SELECT owner, chat FROM fixture;
INSERT INTO public.meshes(id,user_id,conversation_id) SELECT mesh, owner, chat FROM fixture;
INSERT INTO public.previews(user_id,conversation_id,mesh_id) SELECT owner, chat, mesh FROM fixture;

-- Evaluate the installed WITH CHECK expressions over inert candidate rows, without writes.
DO $$
DECLARE tab text; predicate text; permitted boolean;
BEGIN
    FOREACH tab IN ARRAY ARRAY['images','meshes','previews'] LOOP
        SELECT with_check INTO STRICT predicate FROM pg_policies
            WHERE schemaname = 'public' AND tablename = tab AND cmd = 'ALL' AND 'authenticated'=ANY(roles);
        EXECUTE format('SELECT %s FROM (SELECT owner AS user_id, other_chat AS conversation_id, mesh AS mesh_id FROM fixture) %I', predicate, tab) INTO permitted;
        PERFORM pg_temp.expect(permitted IS FALSE, tab || ' rejects mismatched conversation');
    END LOOP;
    SELECT with_check INTO STRICT predicate FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'previews' AND cmd = 'ALL' AND 'authenticated'=ANY(roles);
    EXECUTE format('SELECT %s FROM (SELECT owner AS user_id, chat AS conversation_id, gen_random_uuid() AS mesh_id FROM fixture) previews', predicate) INTO permitted;
    PERFORM pg_temp.expect(permitted IS FALSE, 'preview requires its own mesh');
END $$;

UPDATE public.conversations SET privacy = 'private' FROM fixture WHERE id = chat;
SELECT pg_temp.expect(EXISTS (SELECT 1 FROM public.conversations c, fixture f WHERE c.id = f.chat AND c.privacy = 'private'),
    'owner can still read a private chat');
UPDATE public.conversations SET privacy = 'public' FROM fixture WHERE id = chat;
SELECT pg_temp.expect(EXISTS (SELECT 1 FROM public.conversations c, fixture f WHERE c.id = f.chat AND c.privacy = 'public'),
    'owner can republish the same chat');
RESET ROLE;

-- Evaluate the deployed private-topic predicates using the same topic GUC as Realtime.
DO $$
DECLARE receive text; publish text; allowed boolean;
BEGIN
    SELECT qual INTO STRICT receive FROM pg_policies WHERE schemaname='realtime' AND policyname='Subscribe to own mesh updates';
    SELECT with_check INTO STRICT publish FROM pg_policies WHERE schemaname='realtime' AND policyname='Reserve mesh publishing for services';
    PERFORM set_config('realtime.topic', 'mesh-updates-' || owner::text, true) FROM fixture;
    EXECUTE format('SELECT %s FROM jsonb_populate_record(NULL::realtime.messages, ''{"extension":"broadcast"}'')', receive) INTO allowed;
    PERFORM pg_temp.expect(allowed, 'receive own private broadcasts');
    EXECUTE format('SELECT %s', publish) INTO allowed;
    PERFORM pg_temp.expect(allowed IS FALSE, 'browser publishing reserved for service');
    PERFORM set_config('realtime.topic', 'mesh-updates-' || other::text, true) FROM fixture;
    EXECUTE format('SELECT %s FROM jsonb_populate_record(NULL::realtime.messages, ''{"extension":"broadcast"}'')', receive) INTO allowed;
    PERFORM pg_temp.expect(allowed IS FALSE, 'receipt is scoped to exact user topic');
END $$;
-- Inspect Storage policy decisions without contacting an object store.
DO $$
DECLARE gate text; allowed boolean;
BEGIN
    SELECT qual INTO STRICT gate FROM pg_policies WHERE schemaname='storage' AND policyname='Require owner for direct conversation assets';
    EXECUTE format('SELECT %s FROM (SELECT ''images'' AS bucket_id, owner::text || ''/'' || chat::text || ''/image'' AS name FROM fixture) objects', gate) INTO allowed;
    PERFORM pg_temp.expect(allowed, 'owner can download assets');
    EXECUTE format('SELECT %s FROM (SELECT ''meshes'' AS bucket_id, other::text || ''/'' || other_chat::text || ''/mesh'' AS name FROM fixture) objects', gate) INTO allowed;
    PERFORM pg_temp.expect(allowed IS FALSE, 'raw Storage path is owner-only');
    SELECT qual INTO STRICT gate FROM pg_policies WHERE schemaname='storage' AND policyname='Reserve temporary multiview data for services';
    EXECUTE format('SELECT %s FROM (SELECT ''temp-multiview'' AS bucket_id) objects', gate) INTO allowed;
    PERFORM pg_temp.expect(allowed IS FALSE, 'temporary storage excluded from client policies');
END $$;
RESET ROLE;
SELECT pg_temp.expect((SELECT count(*) FROM pg_constraint
    WHERE contype = 'f' AND confdeltype = 'c' AND cardinality(conkey) = 1
    AND conname IN ('images_conversation_id_fkey_legacy', 'meshes_conversation_id_fkey_legacy',
                    'previews_conversation_id_fkey_legacy', 'previews_mesh_id_fkey_legacy')
    AND connamespace = 'public'::regnamespace) = 4, 'older rows retain ID-only delete cascades');
ROLLBACK;
SELECT '1..1';
SELECT 'ok 1 - CADAM access controls';
