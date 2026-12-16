import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useAuth } from '@/contexts/AuthContext';
import { useConversation } from '@/contexts/ConversationContext';

import { supabase } from '@/lib/supabase';

import type { MeshPreviewImage } from '@/utils/meshUtils';

interface UsePreviewOptions {
  id: string | undefined;
  conversationId: string;
  generate: () => Promise<MeshPreviewImage>;
  enabled?: boolean;
  userId?: string;
}

/**
 * "Get or create" cached preview image.
 * Checks Supabase storage at `images/{userId}/{convId}/preview-{id}` and
 * returns a data URL. Generates and uploads if not cached.
 */
export function usePreview({
  id,
  conversationId,
  generate,
  enabled = true,
  userId: userIdProp,
}: UsePreviewOptions): UseQueryResult<string> {
  const { user } = useAuth();
  const { share } = useConversation();
  const userId = userIdProp ?? user?.id;

  return useQuery({
    queryKey: [share ? 'shared-preview' : 'preview', conversationId, id],
    gcTime: share ? 0 : undefined,
    queryFn: async () => {
      if (!userId || !id) throw new Error('usePreview: missing userId or id');
      if (share) return generate();
      const storagePath = `${userId}/${conversationId}/preview-${id}`;

      const { data: existing } = await supabase.storage
        .from('images')
        .download(storagePath);

      if (existing) {
        return { dataUrl: await blobToDataUrl(existing), cacheable: true };
      }

      const preview = await generate();
      if (!preview.cacheable) return preview;
      const blob = await (await fetch(preview.dataUrl)).blob();

      const { error: uploadError } = await supabase.storage
        .from('images')
        .upload(storagePath, blob, {
          contentType: 'image/png',
          upsert: true,
        });

      if (uploadError) {
        console.warn('[usePreview] upload failed, continuing:', uploadError);
      }

      return preview;
    },
    enabled: enabled && !!userId && !!id,
    select: (preview) => preview.dataUrl,
    staleTime: (query) => (query.state.data?.cacheable ? Infinity : 0),
    retry: false,
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
