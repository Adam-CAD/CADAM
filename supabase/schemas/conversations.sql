CREATE TABLE IF NOT EXISTS "public"."conversations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "user_id" "uuid" NOT NULL,
    "title" "text" NOT NULL,
    "type" "public"."conversation-type" DEFAULT 'parametric'::"public"."conversation-type" NOT NULL,
    "privacy" "public"."privacy_type" DEFAULT 'private'::"public"."privacy_type" NOT NULL,
    "current_message_leaf_id" "uuid",
    link_key uuid DEFAULT gen_random_uuid() NOT NULL,
    "settings" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL
);


CREATE UNIQUE INDEX IF NOT EXISTS conversations_id_user_key ON public.conversations (id, user_id);

CREATE UNIQUE INDEX IF NOT EXISTS conversations_pkey ON "public"."conversations" USING btree (id);

ALTER TABLE "public"."conversations" ADD CONSTRAINT "conversations_pkey" PRIMARY KEY USING INDEX "conversations_pkey";

ALTER TABLE "public"."conversations" ADD CONSTRAINT "conversations_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE CASCADE ON DELETE CASCADE not valid;

ALTER TABLE "public"."conversations" VALIDATE CONSTRAINT "conversations_user_id_fkey";


CREATE INDEX IF NOT EXISTS conversations_created_at_idx ON "public"."conversations" USING btree (created_at);

CREATE INDEX IF NOT EXISTS conversations_updated_at_idx ON "public"."conversations" USING btree (updated_at);

CREATE INDEX IF NOT EXISTS conversations_user_id_idx ON "public"."conversations" USING btree (user_id);


-- Bound older permissive sharing policies on installations upgraded from the legacy app.
CREATE POLICY "Direct reads require ownership" ON public.conversations
AS RESTRICTIVE FOR SELECT TO anon, authenticated
USING (user_id = (SELECT auth.uid()));

CREATE POLICY "Users can manage their own conversations" ON "public"."conversations" USING ( (SELECT "auth"."uid"()) = "user_id" );

ALTER TABLE "public"."conversations" ENABLE ROW LEVEL SECURITY;

-- The Vercel share handler passes the key in the RPC body, outside request URLs.
CREATE FUNCTION public.resolve_conversation_share(target_id uuid, supplied_key uuid)
RETURNS SETOF public.conversations
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
    SELECT c.* FROM public.conversations c
    WHERE c.id = target_id AND c.privacy = 'public' AND c.link_key = supplied_key;
$$;
REVOKE ALL ON FUNCTION public.resolve_conversation_share(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_conversation_share(uuid, uuid) TO service_role;
