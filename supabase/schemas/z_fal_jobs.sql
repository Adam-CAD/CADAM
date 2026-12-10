CREATE TABLE public.fal_jobs (
  request_id uuid PRIMARY KEY,
  mesh_id uuid UNIQUE REFERENCES public.meshes(id) ON DELETE CASCADE,
  preview_id uuid UNIQUE REFERENCES public.previews(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  preferred_format public.mesh_file_type NOT NULL,
  lease_until timestamptz NOT NULL DEFAULT '-infinity',
  finished boolean NOT NULL DEFAULT false,
  CHECK (num_nonnulls(mesh_id, preview_id) = 1)
);

ALTER TABLE public.fal_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fal_jobs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.fal_jobs TO service_role;
