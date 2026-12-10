import { useConversation } from '@/contexts/ConversationContext';
import { supabase } from '@/lib/supabase';
import { loadSharedAsset } from '@/services/share';
import type { SharedImage } from '@shared/share';
import { useQueries, useQuery } from '@tanstack/react-query';

export function useImageData(id: string) {
  const { conversation, share } = useConversation();

  const dataQuery = useQuery({
    queryKey: [
      'imageData',
      conversation.user_id,
      conversation.id,
      id,
      ...(share ? [share.key] : []),
    ],
    queryFn: async () => {
      if (share) {
        const image = share.images.find((image) => image.id === id);
        if (!image) throw new Error('Image unavailable');
        return image;
      }
      const { data, error } = await supabase
        .from('images')
        .select('*')
        .eq('id', id)
        .single()
        .overrideTypes<SharedImage>();

      if (error) {
        throw error;
      }

      return data;
    },
    refetchInterval: (query) => {
      if (query.state.data?.status === 'pending') {
        return 10 * 1000;
      }
      return false;
    },
  });

  const urlQuery = useQuery({
    queryKey: [
      'image',
      conversation.user_id,
      conversation.id,
      id,
      ...(share ? [share.key] : []),
    ],
    enabled: dataQuery.data?.status === 'success',
    queryFn: async () => {
      const reader = new FileReader();
      const data = share
        ? await loadSharedAsset(share, 'images', id)
        : (
            await supabase.storage
              .from('images')
              .download(`${conversation.user_id}/${conversation.id}/${id}`)
          ).data;
      if (!data) {
        throw new Error('Failed to download image');
      }
      const urlPromise = new Promise((resolve) => {
        reader.onload = () => {
          resolve(reader.result as string);
        };
      });
      reader.readAsDataURL(data);
      const url = (await urlPromise) as string;
      return { id, url };
    },
  });

  return { data: dataQuery, url: urlQuery };
}

export function useImagesData(ids: string[]) {
  const { conversation, share } = useConversation();

  const dataQueries = useQueries({
    queries: ids.map((id) => ({
      queryKey: [
        'imageData',
        conversation.user_id,
        conversation.id,
        id,
        ...(share ? [share.key] : []),
      ],
      enabled: !!id,
      queryFn: async () => {
        if (share) {
          const image = share.images.find((image) => image.id === id);
          if (!image) throw new Error('Image unavailable');
          return image;
        }
        const { data, error } = await supabase
          .from('images')
          .select('*')
          .eq('id', id)
          .single()
          .overrideTypes<SharedImage>();

        if (error) {
          throw error;
        }

        return data;
      },
    })),
  });

  const urlQueries = useQueries({
    queries: ids.map((id) => ({
      queryKey: [
        'image',
        conversation.user_id,
        conversation.id,
        id,
        ...(share ? [share.key] : []),
      ],
      enabled: dataQueries.some(
        (query) =>
          query.data && query.data.id === id && query.data.status === 'success',
      ),
      queryFn: async () => {
        const reader = new FileReader();
        const data = share
          ? await loadSharedAsset(share, 'images', id)
          : (
              await supabase.storage
                .from('images')
                .download(`${conversation.user_id}/${conversation.id}/${id}`)
            ).data;
        if (!data) {
          throw new Error('Failed to download image');
        }
        const urlPromise = new Promise((resolve) => {
          reader.onload = () => {
            resolve(reader.result as string);
          };
        });
        reader.readAsDataURL(data);
        const url = (await urlPromise) as string;
        return { id, url };
      },
    })),
  });

  return { data: dataQueries, url: urlQueries };
}
