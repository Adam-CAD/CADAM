CREATE TABLE IF NOT EXISTS "public"."previews" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "status" "public"."generation-status" DEFAULT 'pending'::"public"."generation-status" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "conversation_id" "uuid" NOT NULL,
    "mesh_id" "uuid" NOT NULL
);


CREATE UNIQUE INDEX IF NOT EXISTS previews_pkey ON "public"."previews" USING btree (id);

ALTER TABLE "public"."previews" ADD CONSTRAINT "previews_pkey" PRIMARY KEY USING INDEX "previews_pkey";

ALTER TABLE "public"."previews" ADD CONSTRAINT "previews_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE CASCADE ON DELETE CASCADE not valid;

ALTER TABLE "public"."previews" VALIDATE CONSTRAINT "previews_user_id_fkey";

ALTER TABLE "public"."previews" ADD CONSTRAINT "previews_conversation_id_fkey" FOREIGN KEY (conversation_id, user_id) REFERENCES conversations(id, user_id) ON UPDATE CASCADE ON DELETE CASCADE not valid;

-- Existing data can be validated after owner mismatches are reviewed.

ALTER TABLE "public"."previews" ADD CONSTRAINT "previews_mesh_id_fkey" FOREIGN KEY (mesh_id, conversation_id, user_id) REFERENCES meshes(id, conversation_id, user_id) ON DELETE CASCADE not valid;




ALTER TABLE "public"."previews" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage their own previews" ON public.previews TO authenticated
USING (user_id = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.conversations c
                 WHERE c.id = previews.conversation_id AND c.user_id = (SELECT auth.uid()))
    AND EXISTS (SELECT 1 FROM public.meshes m
                 WHERE m.id = previews.mesh_id AND m.conversation_id = previews.conversation_id
                   AND m.user_id = (SELECT auth.uid())))
WITH CHECK (user_id = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.conversations c
                 WHERE c.id = previews.conversation_id AND c.user_id = (SELECT auth.uid()))
    AND EXISTS (SELECT 1 FROM public.meshes m
                 WHERE m.id = previews.mesh_id AND m.conversation_id = previews.conversation_id
                   AND m.user_id = (SELECT auth.uid())));

-- Preserve deletion of legacy rows until ownership reconciliation is complete.
ALTER TABLE "public"."previews" ADD CONSTRAINT "previews_conversation_id_fkey_legacy" FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON UPDATE CASCADE ON DELETE CASCADE not valid;
ALTER TABLE "public"."previews" VALIDATE CONSTRAINT "previews_conversation_id_fkey_legacy";

-- Preserve deletion of legacy rows until ownership reconciliation is complete.
ALTER TABLE "public"."previews" ADD CONSTRAINT "previews_mesh_id_fkey_legacy" FOREIGN KEY (mesh_id) REFERENCES meshes(id) ON DELETE CASCADE not valid;
ALTER TABLE "public"."previews" VALIDATE CONSTRAINT "previews_mesh_id_fkey_legacy";
