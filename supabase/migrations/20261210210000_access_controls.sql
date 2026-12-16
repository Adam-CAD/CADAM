drop policy if exists "Anyone can view a public conversation" on "public"."conversations";

drop policy if exists "Public conversations images" on "public"."images";

drop policy if exists "Everyone can view meshes associated with public conversations" on "public"."meshes";

drop policy if exists "Public conversations messages" on "public"."messages";

drop policy if exists "Allow public read access to temp multiview images" on "storage"."objects";

drop policy if exists "Public conversations allow anyone to view images_select" on "storage"."objects";

drop policy if exists "Public conversations allow anyone to view meshes_select" on "storage"."objects";

drop policy if exists "User can manage their data" on "public"."images";

drop policy if exists "Users can manage their meshes" on "public"."meshes";

drop policy if exists "Users can manage their own previews" on "public"."previews";

alter table "public"."images" rename constraint "images_conversation_id_fkey" to "images_conversation_id_fkey_legacy";

alter table "public"."meshes" rename constraint "meshes_conversation_id_fkey" to "meshes_conversation_id_fkey_legacy";

alter table "public"."previews" rename constraint "previews_conversation_id_fkey" to "previews_conversation_id_fkey_legacy";

alter table "public"."previews" rename constraint "previews_mesh_id_fkey" to "previews_mesh_id_fkey_legacy";

alter table "public"."conversations" add column "link_key" uuid not null default gen_random_uuid();

CREATE UNIQUE INDEX conversations_id_user_key ON public.conversations USING btree (id, user_id);

CREATE UNIQUE INDEX meshes_id_conversation_user_key ON public.meshes USING btree (id, conversation_id, user_id);

-- Enforce all new writes, including worker writes. Validate older rows after owner review.
alter table "public"."images" add constraint "images_conversation_id_fkey" FOREIGN KEY (conversation_id, user_id) REFERENCES conversations(id, user_id) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;


alter table "public"."meshes" add constraint "meshes_conversation_id_fkey" FOREIGN KEY (conversation_id, user_id) REFERENCES conversations(id, user_id) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;


alter table "public"."previews" add constraint "previews_conversation_id_fkey" FOREIGN KEY (conversation_id, user_id) REFERENCES conversations(id, user_id) ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;


alter table "public"."previews" add constraint "previews_mesh_id_fkey" FOREIGN KEY (mesh_id, conversation_id, user_id) REFERENCES meshes(id, conversation_id, user_id) ON DELETE CASCADE NOT VALID;


set check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.protect_conversation_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
    IF TG_OP = 'INSERT' OR (OLD.privacy = 'public' AND NEW.privacy = 'private') THEN
        NEW.link_key := gen_random_uuid();
    ELSE
        NEW.link_key := OLD.link_key;
    END IF;
    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.resolve_conversation_share(target_id uuid, supplied_key uuid)
 RETURNS SETOF conversations
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
    SELECT c.* FROM public.conversations c
    WHERE c.id = target_id AND c.privacy = 'public' AND c.link_key = supplied_key;
$function$
;

create policy "Direct reads require ownership"
on "public"."conversations"
as restrictive
for select
to anon, authenticated
using ((user_id = ( SELECT auth.uid() AS uid)));


create policy "Direct reads require ownership"
on "public"."messages"
as restrictive
for select
to anon, authenticated
using ((EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = messages.conversation_id) AND (c.user_id = ( SELECT auth.uid() AS uid))))));


create policy "Reserve mesh publishing for services"
on "realtime"."messages"
as restrictive
for insert
to anon, authenticated
with check ((realtime.topic() !~~ 'mesh-updates-%'::text));


create policy "Restrict mesh subscriptions"
on "realtime"."messages"
as restrictive
for select
to anon, authenticated
using (((realtime.topic() !~~ 'mesh-updates-%'::text) OR ((extension = 'broadcast') AND (realtime.topic() = ('mesh-updates-'::text || (( SELECT auth.uid() AS uid))::text)))));


create policy "Subscribe to own mesh updates"
on "realtime"."messages"
as permissive
for select
to authenticated
using (((extension = 'broadcast') AND (realtime.topic() = ('mesh-updates-'::text || (( SELECT auth.uid() AS uid))::text))));


create policy "Require owner for direct conversation assets"
on "storage"."objects"
as restrictive
for select
to anon, authenticated
using (((bucket_id <> ALL (ARRAY['images'::text, 'meshes'::text, 'previews'::text])) OR ((storage.foldername(name))[1] = ( SELECT (auth.uid())::text AS uid))));


create policy "Reserve temporary multiview data for services"
on "storage"."objects"
as restrictive
for all
to anon, authenticated
using ((bucket_id <> 'temp-multiview'::text))
with check ((bucket_id <> 'temp-multiview'::text));


create policy "User can manage their data"
on "public"."images"
as permissive
for all
to authenticated
using (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = images.conversation_id) AND (c.user_id = ( SELECT auth.uid() AS uid)))))))
with check (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = images.conversation_id) AND (c.user_id = ( SELECT auth.uid() AS uid)))))));


create policy "Users can manage their meshes"
on "public"."meshes"
as permissive
for all
to authenticated
using (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = meshes.conversation_id) AND (c.user_id = ( SELECT auth.uid() AS uid)))))))
with check (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = meshes.conversation_id) AND (c.user_id = ( SELECT auth.uid() AS uid)))))));


create policy "Users can manage their own previews"
on "public"."previews"
as permissive
for all
to authenticated
using (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = previews.conversation_id) AND (c.user_id = ( SELECT auth.uid() AS uid))))) AND (EXISTS ( SELECT 1
   FROM meshes m
  WHERE ((m.id = previews.mesh_id) AND (m.conversation_id = previews.conversation_id) AND (m.user_id = ( SELECT auth.uid() AS uid)))))))
with check (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM conversations c
  WHERE ((c.id = previews.conversation_id) AND (c.user_id = ( SELECT auth.uid() AS uid))))) AND (EXISTS ( SELECT 1
   FROM meshes m
  WHERE ((m.id = previews.mesh_id) AND (m.conversation_id = previews.conversation_id) AND (m.user_id = ( SELECT auth.uid() AS uid)))))));


CREATE TRIGGER protect_conversation_link BEFORE INSERT OR UPDATE ON public.conversations FOR EACH ROW EXECUTE FUNCTION protect_conversation_link();

REVOKE ALL ON FUNCTION public.resolve_conversation_share(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_conversation_share(uuid, uuid) TO service_role;

-- Bucket flags are configuration data, outside the generated DDL diff.
INSERT INTO storage.buckets (id, name, public) VALUES ('temp-multiview', 'temp-multiview', false)
ON CONFLICT (id) DO UPDATE SET public = false;
create table "public"."fal_jobs" (
    "request_id" uuid not null,
    "mesh_id" uuid,
    "preview_id" uuid,
    "user_id" uuid not null,
    "conversation_id" uuid not null,
    "preferred_format" mesh_file_type not null,
    "lease_until" timestamp with time zone not null default '-infinity'::timestamp with time zone,
    "finished" boolean not null default false
);


alter table "public"."fal_jobs" enable row level security;

CREATE UNIQUE INDEX fal_jobs_mesh_id_key ON public.fal_jobs USING btree (mesh_id);

CREATE UNIQUE INDEX fal_jobs_pkey ON public.fal_jobs USING btree (request_id);

CREATE UNIQUE INDEX fal_jobs_preview_id_key ON public.fal_jobs USING btree (preview_id);

alter table "public"."fal_jobs" add constraint "fal_jobs_pkey" PRIMARY KEY using index "fal_jobs_pkey";

alter table "public"."fal_jobs" add constraint "fal_jobs_check" CHECK ((num_nonnulls(mesh_id, preview_id) = 1)) not valid;

alter table "public"."fal_jobs" validate constraint "fal_jobs_check";

alter table "public"."fal_jobs" add constraint "fal_jobs_mesh_id_fkey" FOREIGN KEY (mesh_id) REFERENCES meshes(id) ON DELETE CASCADE not valid;

alter table "public"."fal_jobs" validate constraint "fal_jobs_mesh_id_fkey";

alter table "public"."fal_jobs" add constraint "fal_jobs_mesh_id_key" UNIQUE using index "fal_jobs_mesh_id_key";

alter table "public"."fal_jobs" add constraint "fal_jobs_preview_id_fkey" FOREIGN KEY (preview_id) REFERENCES previews(id) ON DELETE CASCADE not valid;

alter table "public"."fal_jobs" validate constraint "fal_jobs_preview_id_fkey";

alter table "public"."fal_jobs" add constraint "fal_jobs_preview_id_key" UNIQUE using index "fal_jobs_preview_id_key";

REVOKE ALL ON TABLE public.fal_jobs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.fal_jobs TO service_role;
