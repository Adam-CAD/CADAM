import { useConversation } from '@/contexts/ConversationContext';
import { sharedAssetData } from '@/hooks/sharedAssets';
import { supabase } from '@/lib/supabase';
import { loadSharedAsset } from '@/services/share';
import type { SharedImage } from '@shared/share';
import { useQueries } from '@tanstack/react-query';

function useImageQueries(ids: string[], pollOwnedImages: boolean) {
  const { conversation, share } = useConversation();

  const ownedImages = useQueries({
    queries: (share ? [] : ids).map((id) => ({
      queryKey: ['imageData', conversation.user_id, conversation.id, id],
      enabled: !!id,
      queryFn: async () => {
        const { data, error } = await supabase
          .from('images')
          .select('id,user_id,conversation_id,created_at,status,prompt')
          .eq('id', id)
          .single();
        if (error) throw error;
        return data;
      },
      refetchInterval: ({ state }: { state: { data?: SharedImage } }) =>
        pollOwnedImages && state.data?.status === 'pending' ? 10_000 : false,
    })),
  });

  const data = share
    ? ids.map((id) => sharedAssetData(share.images, id))
    : ownedImages;

  const url = useQueries({
    queries: ids.map((id, index) => ({
      queryKey: [
        'image',
        conversation.user_id,
        conversation.id,
        id,
        ...(share ? ['shared', data[index].data?.status] : []),
      ],
      gcTime: share ? 0 : undefined,
      enabled: data[index].data?.status === 'success',
      queryFn: async () => {
        const blob = share
          ? await loadSharedAsset(conversation.id, 'images', id)
          : (
              await supabase.storage
                .from('images')
                .download(`${conversation.user_id}/${conversation.id}/${id}`)
            ).data;
        if (!blob) throw new Error('Failed to download image');
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') resolve(reader.result);
            else reject(new Error('Failed to read image data URL'));
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        return { id, url };
      },
    })),
  });
  return { data, url };
}

export function useImageData(id: string) {
  const { data, url } = useImageQueries([id], true);
  return { data: data[0], url: url[0] };
}

export function useImagesData(ids: string[]) {
  return useImageQueries(ids, false);
}
